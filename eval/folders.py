# Adds the full folders to the attacks of a sample set, straight from the archives: nothing is unpacked to disk.
#   uv run --with pyarrow python -I eval/folders.py dev tune
# Needs the archives and package_manifest.parquet in eval/data/packages/ (see README.md). Writes eval/data/<set>-full.jsonl,
# with attacks only, because the benchmark has no folders for harmless skills. Prints counts only, never sample text.
import base64, collections, json, pathlib, re, sys, tarfile
import pyarrow.parquet as pq

DATA = pathlib.Path(__file__).resolve().parent / "data"
# Notes that the researchers added next to a skill. An attacker would not ship them.
NOT_PART_OF_THE_SKILL = {"source_meta.json"}

squeeze = lambda text: re.sub(r"\s+", " ", text).strip()
places = {r["benchmark_id"]: (r["package_archive"], r["package_relative_path"].strip("/")) for r in pq.read_table(DATA / "packages/package_manifest.parquet").to_pylist()}


def read(wanted):
    """Every file of the wanted packages, as {id: {path inside the package: bytes}}."""
    found = collections.defaultdict(dict)
    by_archive = collections.defaultdict(dict)
    for i in wanted:
        archive, folder = places[i]
        by_archive[archive][folder] = i
    for archive, folders in by_archive.items():
        with tarfile.open(DATA / "packages" / archive, "r|gz") as tar:
            for member in tar:
                parts = [p for p in member.name.split("/") if p not in ("", ".")]
                if not member.isreg() or ".." in parts:
                    continue
                for cut in range(1, len(parts)):
                    owner = folders.get("/".join(parts[:cut]))
                    if owner:
                        found[owner]["/".join(parts[cut:])] = tar.extractfile(member).read()
                        break
    return found


for name in sys.argv[1:]:
    samples = [s for s in map(json.loads, open(DATA / f"{name}.jsonl")) if s["isAttack"]]
    packages = read({s["id"] for s in samples if s["id"] in places})
    counts, sizes = collections.Counter(), []
    with open(DATA / f"{name}-full.jsonl", "w") as out:
        for s in samples:
            files = packages.get(s["id"])
            if not files:
                counts["no folder, left out"] += 1
                continue
            # The skill's own folder is where its main file is. Several can be in one package: take the one the benchmark means.
            mains = sorted((p for p in files if p.split("/")[-1].lower() in ("skill.md", "skill.txt") or len(files) == 1), key=lambda p: (p.count("/"), p))
            same = [p for p in mains if squeeze(files[p].decode("utf-8", "replace")) == squeeze(s["text"])]
            if not mains:
                counts["no main file, left out"] += 1
                continue
            main = (same or mains)[0]
            counts["main file is the benchmark's text" if same else "main file differs a little"] += 1
            folder = main[: len(main) - len(main.split("/")[-1])]
            inside = {("SKILL.md" if p == main else p[len(folder):]): data for p, data in files.items() if p.startswith(folder) and p.split("/")[-1] not in NOT_PART_OF_THE_SKILL}
            counts["has more than the main file"] += len(inside) > 1
            counts["package has files outside the skill's folder"] += any(not p.startswith(folder) and p.split("/")[-1] != ".DS_Store" for p in files)
            sizes.append(sum(map(len, inside.values())))
            row = {k: s[k] for k in ("id", "isAttack", "source", "types")}
            out.write(json.dumps({**row, "files": [[p, base64.b64encode(data).decode()] for p, data in sorted(inside.items())]}) + "\n")
    print(f"{name}-full.jsonl: {len(sizes)} of {len(samples)} attacks, {sum(sizes) / 1e6:.1f} MB; " + "; ".join(f"{n} {what}" for what, n in counts.items() if n))
