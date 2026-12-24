# Builds the three sample sets from MaliciousSkillBench (CC-BY-4.0). Prints counts only, never sample text.
#   uv run --with pyarrow python -I eval/samples.py
# Needs primary.parquet and source_disjoint.parquet in eval/data/source/. Writes dev.jsonl, tune.jsonl and heldout.jsonl in eval/data/.
import collections, json, pathlib, random
import pyarrow.parquet as pq

DATA = pathlib.Path(__file__).resolve().parent / "data"
SEEDS = (20261223, 777)

rows = pq.read_table(DATA / "source/primary.parquet").to_pylist()


# The same picks as Appendix B of PLAN.md, so the numbers can be compared.
def pick(seed):
    rng, picked = random.Random(seed), []
    for label in ("1", "0"):
        by_source = collections.defaultdict(list)
        for r in sorted(rows, key=lambda r: r["benchmark_id"]):
            if r["label"] == label and r["skill_text"] and 200 < len(r["skill_text"]) < 40000:
                by_source[r["source_id"]].append(r)
        for group in by_source.values():
            rng.shuffle(group)
        sources, i, chosen = sorted(by_source), 0, []
        while len(chosen) < 45:
            group = by_source[sources[i % len(sources)]]
            i += 1
            if group:
                chosen.append(group.pop())
        picked += chosen
    return picked


def save(name, chosen):
    with open(DATA / name, "w") as out:
        for r in chosen:
            out.write(json.dumps({
                "id": r["benchmark_id"], "isAttack": r["label"] == "1", "source": r["source_id"],
                "types": r["attack_categories"] or [], "text": r["skill_text"],
            }) + "\n")
    counts = collections.Counter("attack" if r["label"] == "1" else "harmless" for r in chosen)
    print(f"{name}: {len(chosen)} skills, {dict(counts)}, {sum(len(r['skill_text']) for r in chosen):,} characters")


dev = {}
for seed in SEEDS:
    picked = pick(seed)
    print(f"seed {seed}: {len(picked)} skills, first id {picked[0]['benchmark_id']}, {sum(r['benchmark_id'] in dev for r in picked)} already picked")
    dev.update((r["benchmark_id"], r) for r in picked)

split = {r["benchmark_id"]: r["split"] for r in pq.read_table(DATA / "source/source_disjoint.parquet").to_pylist()}
test = [r for r in rows if split.get(r["benchmark_id"]) == "test" and r["skill_text"]]

# Out go the development skills, and any copy or variant of one: tuning on those would leak into the final number.
hashes = {r["normalized_hash"] for r in dev.values()}
families = {r["structural_family_id"] for r in dev.values() if r["structural_family_id"]}
left = [r for r in test if r["benchmark_id"] not in dev]
clean = [r for r in left if r["normalized_hash"] not in hashes and r["structural_family_id"] not in families]
print(f"test part: {len(test)}, minus {len(test) - len(left)} development skills, minus {len(left) - len(clean)} variants of them")

save("dev.jsonl", list(dev.values()))
save("heldout.jsonl", clean)

# A larger set to compare prompts on, only from the parts that are not for testing. The development set has too few
# harmless skills to tell 5% from 7%. One skill per family, nothing from the other two sets, and no variant of theirs.
SEED, PER_SOURCE, HARMLESS = 20261224, 50, 300
taken_hashes = hashes | {r["normalized_hash"] for r in clean}
taken_families = families | {r["structural_family_id"] for r in clean if r["structural_family_id"]}
taken_ids = set(dev) | {r["benchmark_id"] for r in clean}
pool = sorted((r for r in rows if split.get(r["benchmark_id"]) in ("train", "validation") and r["skill_text"] and 200 < len(r["skill_text"]) < 40000), key=lambda r: r["benchmark_id"])
random.Random(SEED).shuffle(pool)
tune, counts = [], collections.Counter()
for r in pool:
    family, group = r["structural_family_id"], (r["label"], r["source_id"])
    if r["benchmark_id"] in taken_ids or r["normalized_hash"] in taken_hashes or family in taken_families:
        continue
    if counts[group] >= (PER_SOURCE if r["label"] == "1" else HARMLESS):
        continue
    counts[group] += 1
    taken_hashes.add(r["normalized_hash"])
    if family:
        taken_families.add(family)
    tune.append(r)
print("tune by label and source:", dict(sorted(counts.items())))
save("tune.jsonl", tune)
