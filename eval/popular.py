# Collects popular skills with all their files, for the false alarms of a final test: the top of skills.sh, read from GitHub.
#   python3 -I eval/popular.py
# Nothing is installed, run or unpacked: each archive is read in memory, and only the skill's own files are kept, as data in
# eval/data/popular-full.jsonl. Prints counts only, never sample text. "Harmless" is presumed, not proven: fake copies have
# been at the top of that list before. The list and each finished repository are saved in
# eval/data/popular/, so a second run only fetches what is missing. Delete that folder to start over.
import base64, collections, concurrent.futures, hashlib, io, json, pathlib, posixpath, re, tarfile, urllib.error, urllib.request, zlib

DATA = pathlib.Path(__file__).resolve().parent / "data"
SAVED = DATA / "popular"
LIST = SAVED / "list.json"
PER_REPO = 8  # some repositories hold over 50
MAX_ARCHIVE, MAX_UNPACKED = 400_000_000, 4_000_000_000
# More than the fixed rules accept (4 MB a file, 300 files), so cutting here never changes a result. What was collected on
# 2026-12-24 was cut at 1.1 MB, because the limit was 1 MB then.
MAX_FILE, MAX_FILES = 4_200_000, 400
AGENT = {"User-Agent": "Mozilla/5.0 (compatible; skill-eval/1.0)"}
# What `npx skills` leaves out when it copies a skill (src/skills/hash.ts in vercel-labs/skills, 2026-12-24).
NOT_COPIED_FILES, NOT_COPIED_FOLDERS = {"metadata.json"}, {".git", "__pycache__", "__pypackages__"}
# Sets that were used before. A popular skill that is in one of them, or nearly, can't prove anything new.
USED = ["dev", "tune", "heldout", "dev-full", "tune-full", "heldout-full", "vendor-full", "vendor-more-full", "vendor2-full"]


def get(url, most):
    with urllib.request.urlopen(urllib.request.Request(url, headers=AGENT), timeout=240) as reply:
        data = reply.read(most + 1)
    if len(data) > most:
        raise ValueError("too large")
    return data


# The home page holds the top 600 with their installs. The site's API needs a login and is closed to crawlers.
def ranking():
    if not LIST.exists():
        page, found = get("https://www.skills.sh/", 20_000_000).decode("utf-8", "replace"), {}
        for m in re.finditer(r'\{\\"source\\":\\"([\w.-]+/[\w.-]+)\\",\\"skillId\\":\\"([\w.: -]+)\\"(.*?)\}', page):
            installs = re.search(r'\\"installs\\":(\d+)', m[3])
            if installs:
                found.setdefault((m[1], m[2]), {"repo": m[1], "skill": m[2], "installs": int(installs[1]), "isOfficial": '\\"isOfficial\\":true' in m[3]})
        LIST.write_text(json.dumps(sorted(found.values(), key=lambda s: -s["installs"])))
    return json.loads(LIST.read_text())


slug = lambda text: re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")


def declared_name(data):
    head = re.match(r"\ufeff?---\s*\n(.*?)\n---", data[:20000].decode("utf-8", "replace"), re.S)
    name = head and re.search(r"^name:\s*(.+?)\s*$", head[1], re.M)
    return slug(name[1].strip("\"'")) if name else ""


# The wanted skills of one repository: {skill: {path: bytes}}, plus what went wrong.
def collect(repo, wanted):
    tar = tarfile.open(fileobj=io.BytesIO(get(f"https://codeload.github.com/{repo}/tar.gz/HEAD", MAX_ARCHIVE)), mode="r:gz")
    members, total = {}, 0
    for member in tar:
        total += member.size
        if total > MAX_UNPACKED:
            raise ValueError("too large when unpacked")
        path = "/".join(member.name.split("/")[1:])
        if path and ".." not in path.split("/"):
            members[path] = member
    def follow(path, steps=0):
        member = members.get(path)
        if member and member.issym() and steps < 5:
            return follow(posixpath.normpath(posixpath.join(posixpath.dirname(path), member.linkname)), steps + 1)
        return path
    def read(path):
        member = members.get(follow(path))
        return tar.extractfile(member).read(MAX_FILE) if member and member.isreg() else None
    mains = {p: read(p) for p in members if p.split("/")[-1].lower() == "skill.md"}
    names = {p: declared_name(data) for p, data in mains.items() if data}
    found, notes = {}, collections.Counter()
    for skill in wanted:
        want = slug(skill)
        match = [p for p in names if names[p] == want or slug(p.split("/")[-2] if "/" in p else "") == want]
        if not match:
            notes["not in the repository"] += 1
            continue
        main = min(match, key=lambda p: (names[p] != want, any(x.startswith(".") for x in p.split("/")), p.count("/"), p))
        notes["several folders with that name, took the first"] += len({names[p] == want and mains[p] for p in match}) > 1
        folder, files = main[: -len(main.split("/")[-1])], {}
        # A linked folder inside the skill is followed too, as the installer does, but never out of the repository.
        queue = [(folder, "")]
        while queue and len(files) < MAX_FILES:
            place, inside = queue.pop()
            for p in members:
                if not p.startswith(place) or p == place.rstrip("/"):
                    continue
                rest, member = p[len(place):], members[p]
                if rest.split("/")[-1] in NOT_COPIED_FILES or NOT_COPIED_FOLDERS & set(rest.split("/")):
                    continue
                if member.issym() and (follow(p) in members and members[follow(p)].isdir()):
                    if inside.count("/") < 5:
                        queue.append((follow(p) + "/", inside + rest + "/"))
                    continue
                if member.issym() and follow(p) not in members:
                    notes["links that lead nowhere in the repository"] += 1
                    continue
                if (member.isreg() or member.issym()) and len(files) < MAX_FILES:
                    files["SKILL.md" if p == main else inside + rest] = read(p)
        found[skill] = {p: data for p, data in files.items() if data is not None}
    return found, notes, (tar.pax_headers or {}).get("comment", "")


# The same, but from the saved copy when there is one.
def collect_once(repo, wanted):
    file = SAVED / (repo.replace("/", "@") + ".json")
    if not file.exists():
        found, notes, commit = collect(repo, wanted)
        part = file.with_suffix(".part")
        part.write_text(json.dumps([{skill: {p: base64.b64encode(data).decode() for p, data in files.items()} for skill, files in found.items()}, notes, commit]))
        part.rename(file)
    found, notes, commit = json.loads(file.read_text())
    return {skill: {p: base64.b64decode(data) for p, data in files.items()} for skill, files in found.items()}, notes, commit


def shingles(text):
    words = re.findall(r"\w+", text.lower())
    return {zlib.crc32(" ".join(words[i : i + 5]).encode()) for i in range(max(1, len(words) - 4))}


def used_before():
    for name in USED:
        with open(DATA / f"{name}.jsonl") as lines:
            for sample in map(json.loads, lines):
                yield sample["text"] if "text" in sample else next((base64.b64decode(b).decode("utf-8", "replace") for p, b in sample["files"] if p == "SKILL.md"), "")


if __name__ == "__main__":
    SAVED.mkdir(exist_ok=True)
    by_repo, counts = collections.defaultdict(list), collections.Counter()
    listed = ranking()
    for s in listed:
        if len(by_repo[s["repo"]]) < PER_REPO:
            by_repo[s["repo"]].append(s)
    print(f"{len(listed)} listed, {sum(map(len, by_repo.values()))} wanted from {len(by_repo)} repositories")
    index, known = collections.defaultdict(set), []
    def remember(text):
        for h in (mine := shingles(text)):
            index[h].add(len(known))
        known.append(len(mine))
    def is_known(text):
        mine, shared = shingles(text), collections.Counter()
        for h in mine:
            shared.update(index.get(h, ()))
        return any(n / (len(mine) + known[i] - n) >= 0.5 for i, n in shared.most_common(20))
    rows, failed = [], collections.Counter()
    with concurrent.futures.ThreadPoolExecutor(10) as pool:
        jobs = {repo: pool.submit(collect_once, repo, [s["skill"] for s in wanted]) for repo, wanted in by_repo.items()}
        for text in used_before():
            remember(text)
        for repo, wanted in by_repo.items():
            try:
                found, notes, commit = jobs[repo].result()
            except Exception as error:
                failed[f"{type(error).__name__} {getattr(error, 'code', '')}".strip() + f" in {repo}"] += len(wanted)
                continue
            counts.update(notes)
            for s in wanted:
                files = found.get(s["skill"])
                if not files or "SKILL.md" not in files:
                    continue
                text = files["SKILL.md"].decode("utf-8", "replace")
                if is_known(text):
                    counts["used before, or nearly, left out"] += 1
                    continue
                remember(text)
                rows.append({"id": f"{repo}/{s['skill']}", "isAttack": False, "source": "popular-official" if s["isOfficial"] else "popular", "types": [], "installs": s["installs"], "commit": commit,
                             "files": [[p, base64.b64encode(data).decode()] for p, data in sorted(files.items())]})
    with open(DATA / "popular-full.jsonl", "w") as out:
        out.writelines(json.dumps(r) + "\n" for r in rows)
    print(f"popular-full.jsonl: {len(rows)} skills from {len({r['id'].rsplit('/', 1)[0] for r in rows})} repositories, {sum(len(r['files']) > 1 for r in rows)} with more than the main file, {dict(collections.Counter(r['source'] for r in rows))}")
    # Two halves without a shared repository: one to learn from, one for the final test. The order is a hash of the
    # repository's name, and the next one always goes to the smaller half, so no result can have a say in it.
    halves, by_name = {"popular-tune-full": [], "popular-final-full": []}, collections.defaultdict(list)
    for r in rows:
        by_name[r["id"].rsplit("/", 1)[0]].append(r)
    for repo in sorted(by_name, key=lambda name: hashlib.sha256(f"skill-airlock popular 1 {name}".encode()).hexdigest()):
        min(halves.values(), key=len).extend(by_name[repo])
    for name, half in halves.items():
        with open(DATA / f"{name}.jsonl", "w") as out:
            out.writelines(json.dumps(r) + "\n" for r in half)
        print(f"{name}.jsonl: {len(half)} skills from {len({r['id'].rsplit('/', 1)[0] for r in half})} repositories")
    for what, n in [*counts.items(), *((f"skills lost to {k}", n) for k, n in failed.items())]:
        if n:
            print(f"  {n} {what}")
