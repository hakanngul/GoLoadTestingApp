# Benchmark: GoLoad, k6 and Locust

How much load can one CPU core generate, and are the reported latencies right?

## Results

Measured in December 2026 on a 4-core cloud VM (Intel Xeon 2.30 GHz, Linux, Go 1.27.5), GoLoad v0.2.0 (before its release), k6 1.8.3, Locust 2.48.0 (`FastHttpUser`, Python 3.13). Median of 3 rounds of 10 seconds.

**Throughput:** 50 users request a small JSON document as fast as they can; the tool is limited to one core.

| | requests/s (min-max) | CPU per request | peak memory |
|---|---|---|---|
| GoLoad | 40,946 (38,984-41,691) | 25 µs | 36 MB |
| k6 | 20,269 (18,534-20,703) | 50 µs | 103 MB |
| Locust | 8,547 (8,404-8,586) | 121 µs | 56 MB |

**Accuracy:** 10 users request an endpoint that sleeps for 20 ms.

| | p50 | p95 | p99 |
|---|---|---|---|
| GoLoad | 20.9 ms | 21.3 ms | 21.6 ms |
| k6 | 21.1 ms | 21.7 ms | 22.0 ms |
| Locust | 21.0 ms | 21.0 ms | 22.0 ms |
| server's own measurement | 20.6 ms | 20.9 ms | 21.1 ms |

All three are accurate at this load. Locust reports whole milliseconds.

## What this does not show

- It is one simple HTTP scenario, written and run by GoLoad's own author. Real scenarios parse, check and think, which changes the numbers.
- Tool and target share one machine and talk over loopback. Compare the tools with each other; do not read the figures as what you will get over a network.
- Only one core per tool was measured, not how the tools scale. GoLoad and k6 use all cores of a machine; Locust needs one process per core.
- Speed is rarely the reason to choose a load testing tool. For most tests any of the three is fast enough.

## Method

- The tool is pinned to core 0 and the target to the other cores, so they do not compete for CPU.
- The target counts the requests. Requests/s is the median of its full seconds, not what the tool reports.
- CPU time and peak memory are those of the tool's process, start-up included.
- The order of the tools rotates each round. All use their default settings apart from the load.

Run it yourself (Linux, 4 or more cores, about 3 minutes):

```bash
go install go.k6.io/k6@latest
pip install locust
python3 benchmarks/run.py --k6 "$(go env GOPATH)/bin/k6"
```
