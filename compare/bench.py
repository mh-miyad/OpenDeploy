import http.client, json, re, statistics, subprocess, sys, threading, time

product, port = sys.argv[1], int(sys.argv[2])
S = "/tmp/stage/"
SECONDS, AT_ONCE = 15, 32
headers = {"Content-Type": "application/json", "Accept": "application/json", "Origin": f"http://localhost:{port}"}


def call(c, method, path, body=None):
    c.request(method, path, body, headers)
    r = c.getresponse()
    return r, r.read()


c = http.client.HTTPConnection("localhost", port, timeout=30)
if product == "coolify":
    path = "/api/v1/projects"
    headers["Authorization"] = "Bearer " + open(S + "token").read()
else:
    path = "/api/trpc/project.all"
    mail, password = open(S + "login").read().split()
    r, b = call(c, "POST", "/api/auth/sign-in/email", json.dumps({"email": mail, "password": password}))
    assert r.status == 200, (r.status, b[:200])
    headers["Cookie"] = "; ".join(v.split(";")[0] for k, v in r.getheaders() if k.lower() == "set-cookie")
    have = len(json.loads(call(c, "GET", path)[1])["result"]["data"]["json"])
    for i in range(have, 11):
        r, b = call(c, "POST", "/api/trpc/project.create", json.dumps({"json": {"name": f"Project {i}", "description": "Same data in all"}}))
        assert r.status == 200, (r.status, b[:300])


def memory():
    text = subprocess.check_output(["docker", "stats", "--no-stream", "--format", "{{.Name}} {{.MemUsage}}"], text=True)
    found = {n: float(v) * {"KiB": 1 / 1024, "MiB": 1, "GiB": 1024}[u] for n, v, u in re.findall(r"^(\S+) ([\d.]+)(\w+)", text, re.M)}
    if product == "opendeploy":
        group = subprocess.check_output(["systemctl", "show", "opendeploy", "-p", "ControlGroup", "--value"], text=True).strip()
        stat = dict(line.split() for line in open(f"/sys/fs/cgroup{group}/memory.stat"))
        found["opendeploy (program)"] = (int(open(f"/sys/fs/cgroup{group}/memory.current").read()) - int(stat["inactive_file"])) / 1048576
    return {n: round(v, 1) for n, v in found.items()}


result = {"memory at rest": memory()}
times = []
for i in range(170):
    a = time.perf_counter()
    r, b = call(c, "GET", path)
    assert r.status == 200, (r.status, b[:200])
    if i >= 20:
        times.append((time.perf_counter() - a) * 1000)
result["one answer, median ms"] = round(statistics.median(times), 1)
done, stop = [0] * AT_ONCE, time.time() + SECONDS


def work(i):
    c = http.client.HTTPConnection("localhost", port, timeout=30)
    while time.time() < stop:
        r, _ = call(c, "GET", path)
        done[i] += r.status == 200


threads = [threading.Thread(target=work, args=(i,)) for i in range(AT_ONCE)]
[t.start() for t in threads]
last = 0
for second in range(1, SECONDS + 1):
    time.sleep(max(0, stop - SECONDS + second - time.time()))
    now = sum(done)
    print(f"  {second:>2} s  {now - last:>5} requests/s  \033[46m{' ' * ((now - last) // 20)}\033[0m", flush=True)
    last = now
[t.join() for t in threads]
result["requests per second"] = round(sum(done) / SECONDS)
result["memory under load"] = memory()
json.dump(result, open(S + "bench.json", "w"), indent=1)
print(f"\n\033[1;33m{result['requests per second']} requests per second, one answer takes {result['one answer, median ms']} ms\033[0m\n", flush=True)
