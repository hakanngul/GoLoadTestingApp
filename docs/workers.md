# Remote workers (for DevOps)

A worker is the same `goloadtest` binary (or Docker image) started as
`goloadtest worker`. It dials the master, waits for work and sends load to the
target. Add capacity by starting more workers; remove it by stopping them. No
change on the master is needed for either.

```
  workers (any number) ──── gRPC, outbound only ────►  master :9090
         │                                            master :8080  ◄── users, CI, API
         └──── HTTP / WebSocket load ────►  target system
```

- Workers connect **out** to the master. They need no inbound port, no
  database and no disk.
- The master splits each run's load exactly across the workers it picks and
  starts them at the same instant.
- A run asks for N workers (the test's `workers`, `--workers` in
  `remote run`). It starts only if N workers are **idle** at that moment;
  otherwise it fails with `not enough idle workers: N requested, M idle`.
  The master in-process generator is used only when no remote worker is
  connected and N <= 1.

## 1. Master settings

The master must listen for workers. `make serve` disables this
(`-grpc-addr ""`); production must not.

| Variable | Value |
|---|---|
| `GOLOAD_GRPC_ADDR` | `:9090` (default). `""` turns distributed mode off. |
| `GOLOAD_WORKER_TOKEN` | Shared secret, at least 32 random bytes: `openssl rand -hex 32`. Required when gRPC is on. |

Store the token in your secret manager (Kubernetes Secret, AWS SSM / Secrets
Manager, Vault). Workers and master must use the same value. Rotating it
means restarting the master and every worker with the new value.

## 2. Worker settings

| Variable | Flag | Required | Meaning |
|---|---|---|---|
| `GOLOAD_MASTER` | `-master` | yes | Master gRPC address, `host:9090`. |
| `GOLOAD_WORKER_TOKEN` | `-token` | yes | Same value as the master. Prefer the env var; flags show up in `ps`. |
| `GOLOAD_WORKER_ID` | `-id` | no | Name shown in Settings → Workers. Default: hostname plus a random suffix. Must be unique. |
| `GOLOAD_ALLOWED_TARGETS` | `-allow-targets` | no | Hosts a redirect may lead to. Empty: redirects are followed only to the scenario's own target hosts. |
| – | `-insecure` | no | `true` (default): plaintext gRPC. `false`: TLS, verified against the system CA roots. See [TLS](#5-tls). |

**Version:** run the same image tag on the master and all workers. The
version is shown per worker in Settings → Workers; a mixed fleet is not
supported.

## 3. Network and firewall

| From | To | Port | Why |
|---|---|---|---|
| worker | master | TCP 9090 | gRPC control stream (one long-lived connection per worker) |
| worker | target system | the target's ports (usually 443/80) | the load itself |
| users, CI | master | TCP 8080 (or the ingress/LB in front of it) | UI and API |

- Open 9090 **only** to the worker network (security group, NetworkPolicy,
  firewall). Never expose it to the internet without TLS.
- The target must accept traffic from the workers' source IPs (NAT gateway
  or node IPs). Tell the target team which IPs to allow.
- Long-lived connections: if a load balancer sits between workers and master,
  set its idle timeout above 60 s. Workers send a heartbeat every second; the
  master marks a worker `lost` after 5 s of silence.

## 4. Deployment examples

Replace `goload.example.com` and the image with yours.

### Docker (one host per worker)

```bash
docker run -d --name goload-worker --restart unless-stopped \
  --network host --ulimit nofile=1048576:1048576 \
  -e GOLOAD_MASTER=goload.example.com:9090 \
  -e GOLOAD_WORKER_TOKEN="$GOLOAD_WORKER_TOKEN" \
  registry.example.com/goloadtest:v1.2.3 worker
```

`--network host` avoids Docker NAT overhead at high request rates. Start one
worker per host; several workers on one host share its CPU and network and
add no capacity.

### Kubernetes

```yaml
apiVersion: v1
kind: Secret
metadata: { name: goload-worker, namespace: goload }
type: Opaque
stringData:
  GOLOAD_WORKER_TOKEN: "<same value as the master>"
---
apiVersion: apps/v1
kind: Deployment
metadata: { name: goload-worker, namespace: goload }
spec:
  replicas: 3                       # = how many workers a run can use
  selector: { matchLabels: { app: goload-worker } }
  template:
    metadata: { labels: { app: goload-worker } }
    spec:
      # One worker per node, so workers do not share CPU and network.
      affinity:
        podAntiAffinity:
          preferredDuringSchedulingIgnoredDuringExecution:
            - weight: 100
              podAffinityTerm:
                topologyKey: kubernetes.io/hostname
                labelSelector: { matchLabels: { app: goload-worker } }
      terminationGracePeriodSeconds: 30
      containers:
        - name: worker
          image: registry.example.com/goloadtest:v1.2.3
          args: ["worker"]
          env:
            - { name: GOLOAD_MASTER, value: "goload-master.goload.svc:9090" }
            # The pod name is unique and readable in Settings → Workers.
            - name: GOLOAD_WORKER_ID
              valueFrom: { fieldRef: { fieldPath: metadata.name } }
          envFrom:
            - secretRef: { name: goload-worker }
          resources:
            requests: { cpu: "2", memory: 1Gi }
            limits: { memory: 2Gi }   # no CPU limit: throttling distorts latency
```

- Scale with `kubectl -n goload scale deploy/goload-worker --replicas=5`.
- Expose the master's 9090 to the workers with a `ClusterIP` Service
  (`goload-master`, port 9090). Workers outside the cluster need an internal
  LoadBalancer.
- The worker has no HTTP health endpoint, so there is no liveness or
  readiness probe. A worker that loses the master reconnects by itself
  (1 s to 30 s back-off); one that is rejected (wrong token) exits, and the
  pod restarts and shows the error in its log.
- Do not let an autoscaler or `kubectl rollout restart` remove workers while a
  run is going: a stopped worker aborts its share of the run, the master
  logs a warning and the run continues with the remaining workers, so it
  sends less load than requested.

### systemd (VM without Docker)

```ini
# /etc/systemd/system/goload-worker.service
[Unit]
Description=GoLoad worker
After=network-online.target
Wants=network-online.target

[Service]
EnvironmentFile=/etc/goload/worker.env   # GOLOAD_MASTER=..., GOLOAD_WORKER_TOKEN=... (chmod 600)
ExecStart=/usr/local/bin/goloadtest worker
Restart=always
RestartSec=5
LimitNOFILE=1048576
DynamicUser=yes

[Install]
WantedBy=multi-user.target
```

`systemctl enable --now goload-worker`.

### AWS, created per run

The master can also launch spot workers for each run and terminate them
afterwards (`GOLOAD_PROVISIONER=aws`); see `internal/provision/aws.go` for what it needs. Manually started
workers and provisioned ones can be mixed: idle connected workers are used
first.

## 5. TLS

The master's gRPC port is **plaintext** today, so the worker token and the
metrics travel unencrypted. Use it only inside a private network (VPC, cluster
network, VPN).

If workers must cross an untrusted network, terminate TLS in front of the
master (for example an NLB TLS listener, an Envoy/NGINX gRPC proxy or an
Ingress with gRPC support) and start workers with `-insecure=false`. The
worker then verifies the proxy's certificate against the system CA roots.
Built-in TLS on the master is not available yet.

## 6. Sizing

- Each worker's CPU is shown in Settings → Workers and as "Generator CPU" on a
  live run. Above about 80 % the generator itself becomes the bottleneck and
  latency numbers are inflated: add workers instead of raising the load.
- Raise the open-file limit (`nofile`) on worker hosts; each virtual user and
  connection uses a file descriptor.
- Start with 2 vCPU per worker and measure; scaling out is usually better
  than one large worker because the network interface is also a limit.

## 7. Checking and troubleshooting

Settings → Workers (superadmin) lists every connected worker with its state
(`idle`, `busy`, `lost`), address, CPU and version. Lost workers stay listed
for 5 minutes. The master logs `cluster: worker connected` with the worker's
id, address and version.

| Symptom | Cause and fix |
|---|---|
| Worker exits with `master rejected worker: ... invalid or missing worker token` | Token differs from the master's. Check the secret on both sides. |
| Worker logs `connection to master lost; reconnecting` repeatedly | Port 9090 not reachable (firewall, security group, Service), or the master runs with `-grpc-addr ""`. Test with `nc -vz <master> 9090` from the worker host. |
| Run fails with `not enough idle workers: N requested, M idle` | Fewer idle workers than the run asks for. Start more workers, lower `workers`, or wait for busy ones. |
| Worker shown as `lost` during a run | Network drop, node eviction or a worker that was stopped. The run continues with the others; check the worker's host and log. |
| Workers connect but the run reports connection errors to the target | The target does not allow the workers' source IPs, or DNS on the worker host cannot resolve it. |
| Worker list shows different versions | Images out of sync. Deploy the master's tag to every worker. |
