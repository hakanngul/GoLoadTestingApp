#!/usr/bin/env python3
"""Compares GoLoad, k6 and Locust. Linux, 4 or more cores; see docs/benchmark.md.

usage: benchmarks/run.py [--k6 PATH] [--locust PATH] [--rounds N]
"""
import argparse
import csv
import json
import os
import statistics
import subprocess
import sys
import tempfile
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
STATS = "http://127.0.0.1:9100/stats"
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def stats():
    return json.load(opener.open(STATS, timeout=5))


def goload(tmp, sc):
    out = f"{tmp}/goload.json"
    return [f"{tmp}/goload", "run", "-quiet", "-out", out, sc], lambda: goload_latency(out)


def goload_latency(path):
    s = json.load(open(path))["summary"]  # nanoseconds
    return s["P50"] / 1e6, s["P95"] / 1e6, s["P99"] / 1e6


def k6(tmp, sc):
    out = f"{tmp}/k6.json"

    def latency():
        m = json.load(open(out))["metrics"]["http_req_duration"]
        return m["med"], m["p(95)"], m["p(99)"]
    return [args.k6, "run", "-q", "--summary-export", out, f"{HERE}/k6.js"], latency


def locust(tmp, sc):
    users = "50" if sc == "fast" else "10"

    def latency():
        row = [r for r in csv.DictReader(open(f"{tmp}/l_stats.csv")) if r["Name"] == "Aggregated"][0]
        return float(row["50%"]), float(row["95%"]), float(row["99%"])
    return [args.locust, "-f", f"{HERE}/locustfile.py", "--headless", "-u", users, "-r", users,
            "-t", "10s", "--csv", f"{tmp}/l", "--only-summary"], latency


def once(tool, tmp, sc):
    stats()
    cmd, latency = tool(tmp, sc)
    env = dict(os.environ, SCENARIO=sc, K6_NO_USAGE_REPORT="true")
    with open(f"{tmp}/log", "w") as log:
        p = subprocess.Popen(["taskset", "-c", "0", *cmd], env=env, stdout=log, stderr=log)
        _, status, use = os.wait4(p.pid, 0)
    p.returncode = os.waitstatus_to_exitcode(status)
    if p.returncode:
        sys.exit(f"{cmd[0]} failed:\n" + open(f"{tmp}/log").read())
    s = stats()
    per_second = [n for _, n in sorted((int(k), v) for k, v in s["seconds"].items())]
    total = sum(per_second)
    delays = sorted(s["delays"] or [0])
    return {
        "rps": statistics.median(per_second[1:-1]),  # without the partial seconds
        "cpu_us": (use.ru_utime + use.ru_stime) / total * 1e6,
        "mem_mb": use.ru_maxrss / 1024,
        "latency": latency(),
        "served": tuple(delays[int(q * (len(delays) - 1))] for q in (0.5, 0.95, 0.99)),
    }


ap = argparse.ArgumentParser()
ap.add_argument("--k6", default="k6")
ap.add_argument("--locust", default="locust")
ap.add_argument("--rounds", type=int, default=3)
args = ap.parse_args()
tools = {"GoLoad": goload, "k6": k6, "Locust": locust}
results = {(sc, t): [] for sc in ("fast", "delay") for t in tools}
with tempfile.TemporaryDirectory() as tmp:
    for name in ("target", "goload"):
        subprocess.run(["go", "build", "-o", f"{tmp}/{name}", f"./benchmarks/{name}"],
                       cwd=os.path.dirname(HERE), check=True)
    target = subprocess.Popen(["taskset", "-c", f"1-{os.cpu_count() - 1}", f"{tmp}/target"])
    try:
        time.sleep(1)
        for i in range(args.rounds):
            for sc in ("fast", "delay"):
                order = list(tools)
                for t in order[i % 3:] + order[:i % 3]:  # no tool always goes first
                    results[sc, t].append(once(tools[t], tmp, sc))
    finally:
        target.terminate()


def mid(rows, f):
    return statistics.median(f(r) for r in rows)


print("| /fast, 50 users | requests/s (min-max) | CPU per request | peak memory |\n|---|---|---|---|")
for t in tools:
    r = results["fast", t]
    lo, hi = min(x["rps"] for x in r), max(x["rps"] for x in r)
    print(f"| {t} | {mid(r, lambda x: x['rps']):,.0f} ({lo:,.0f}-{hi:,.0f}) | {mid(r, lambda x: x['cpu_us']):.0f} µs "
          f"| {mid(r, lambda x: x['mem_mb']):.0f} MB |")
print("\n| /delay, 10 users | p50 | p95 | p99 |\n|---|---|---|---|")
for t in tools:
    r = results["delay", t]
    print(f"| {t} | " + " | ".join(f"{mid(r, lambda x: x['latency'][i]):.1f} ms" for i in range(3)) + " |")
rows = [x for t in tools for x in results["delay", t]]
print("| server's own measurement | " + " | ".join(f"{mid(rows, lambda x: x['served'][i]):.1f} ms" for i in range(3)) + " |")
