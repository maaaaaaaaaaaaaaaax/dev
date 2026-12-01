#!/usr/bin/env python3
"""dev tune: reads runs.log, prints suggestions. Never writes anything.

args: runs.log since(e.g. 30d) conf
conf lines: "<tier> <model> <effort>" or "<NAME> <int>"
runs.log columns (tab): ts issue tier stage model secs rc credits tokens
  [auto_tier forced check retries recipes run repo]; stage "_run" = end-of-run row.
credits are per stage (dev logs the difference on resumed sessions), so a run's cost is the sum.
Only pipeline tiers xs/s/m/l are analysed; "review" and "cache" rows are skipped.
"""
import sys
import statistics
import datetime
import collections

log, since, conf = sys.argv[1], sys.argv[2], sys.argv[3]
days = int(since.rstrip("d") or 30)
cut = (datetime.datetime.now() - datetime.timedelta(days=days)).strftime("%Y-%m-%dT%H:%M:%S")

cur, vals = {}, {}
for ln in conf.splitlines():
    p = ln.split()
    if len(p) == 3:
        cur[p[0]] = (p[1], p[2])
    elif len(p) == 2:
        vals[p[0]] = int(p[1])


def num(x):
    try:
        return float(x)
    except ValueError:
        return 0.0


runs = collections.OrderedDict()
for ln in open(log):
    f = ln.rstrip("\n").split("\t")
    if len(f) < 9 or f[0] < cut or f[2] not in ("xs", "s", "m", "l"):
        continue
    key = f[14] if len(f) > 14 and f[14] not in ("", "-") else f[1] + "@" + f[0][:10]
    r = runs.setdefault(key, dict(tier=f[2], model=f[4], credits=0.0, secs=0.0, fixfail=0,
                                  check="-", retries=0, forced=0, auto=None, issue=f[1]))
    if f[3] == "_run":
        if len(f) > 13:
            r["auto"] = f[9]
            r["forced"] = int(num(f[10]))
            r["check"] = f[11]
            r["retries"] = int(num(f[12]))
        continue
    r["credits"] += num(f[7])
    r["secs"] += num(f[5])
    if f[3].startswith("fix"):
        r["fixfail"] += 1

done = list(runs.values())
print("# dev tune: last %s, %d runs. Nothing is changed. Paste lines you agree with into tiers.conf.\n" % (since, len(done)))
if len(done) < 3:
    print("not enough data yet (need >= 3 runs).")
    sys.exit(0)

by = collections.defaultdict(list)
for r in done:
    by[r["tier"]].append(r)

print("## 1. tier fit")
for t in ("xs", "s", "m", "l"):
    rs = by.get(t, [])
    if not rs:
        continue
    cs = [r["credits"] for r in rs]
    med = statistics.median(cs)
    print("%-3s runs=%d credits avg=%.2f median=%.2f max=%.2f secs avg=%d" % (
        t, len(rs), statistics.mean(cs), med, max(cs), statistics.mean(r["secs"] for r in rs)))
    if len(rs) >= 3 and t in ("xs", "s"):
        for r in rs:
            if r["credits"] > max(3, 2 * med):
                print("   flag: issue %s cost %.2f (> 2x median and > 3); tasks like it fit the next tier up" % (r["issue"], r["credits"]))
    if len(rs) >= 3 and t == "m" and med < 1:
        print("   hint: m median < 1 credit; such tasks may fit s")

print("\n## 2. retry pressure (fix attempts needed)")
ladder = ["low", "medium", "high", "xhigh"]
found = False
for t, rs in by.items():
    if len(rs) < 3:
        continue
    rate = sum(1 for r in rs if r["fixfail"] or r["retries"]) / len(rs)
    if rate > 0.3:
        found = True
        eff = cur.get(t, ("default", "default"))[1]
        nxt = ladder[min(ladder.index(eff) + 1, 3)] if eff in ladder else "high"
        print("%s: %d%% of runs needed fixes. try:\nTIER_%s_EFFORT=%s" % (t, rate * 100, t, nxt))
if not found:
    print("none above 30%")

print("\n## 3. model comparison (>= 3 runs per model in a tier)")
found = False
for t, rs in by.items():
    ms = collections.defaultdict(list)
    for r in rs:
        ms[r["model"]].append(r)
    ms = {m: v for m, v in ms.items() if len(v) >= 3}
    if len(ms) < 2:
        continue
    stat = {m: (sum(1 for r in v if r["check"] != "red") / len(v), statistics.mean(r["credits"] for r in v))
            for m, v in ms.items()}
    best = max(g for g, _ in stat.values())
    pick = min((m for m, (g, c) in stat.items() if g >= best), key=lambda m: stat[m][1])
    found = True
    for m, (g, c) in stat.items():
        print("%s %-24s green=%d%% credits avg=%.2f" % (t, m, g * 100, c))
    print("TIER_%s_MODEL=%s" % (t, pick))
if not found:
    print("not enough data (need two models with >= 3 runs in the same tier)")

print("\n## 4. classifier misses (you forced a different size)")
miss = collections.Counter((r["auto"], r["tier"]) for r in done
                           if r["forced"] and r["auto"] and r["auto"] != r["tier"])
order = {"xs": 0, "s": 1, "m": 2, "l": 3}
found = False
xs_max = vals.get("SIZE_BUG_XS_MAX", 800)
s_max = vals.get("SIZE_TECH_S_MAX", 1500)
for (a, f), n in miss.items():
    if n < 3:
        continue
    found = True
    up = order.get(f, 0) > order.get(a, 0)
    k = 0.75 if up else 1.25
    print("auto picked %s, you forced %s, %d times. try %s:" % (a, f, n, "lowering" if up else "raising"))
    print("SIZE_BUG_XS_MAX=%d\nSIZE_TECH_S_MAX=%d" % (int(xs_max * k), int(s_max * k)))
if not found:
    print("no repeated misses")
