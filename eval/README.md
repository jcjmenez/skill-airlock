# Measuring the reviewer

These scripts run the plugin's own check on known attacks and harmless skills, and count what it gets right. They aren't part of the plugin.

**Samples are data.** Nothing here installs or runs a skill, the model that reads them has no tools, and the scripts print only counts and ids. Keep it that way. All data stays in `eval/data/`, which git ignores.

## Set up

1. `cd eval && npm install`
2. Put `primary.parquet` and `splits/source_disjoint.parquet` from [MaliciousSkillBench](https://huggingface.co/datasets/ProtectSkills/MaliciousSkillBench) (CC-BY-4.0) in `eval/data/source/`.
3. From the main folder: `uv run --with pyarrow python -I eval/samples.py`, then `node eval/cases.mjs`.
4. For the full folders: put the `.tar.gz` files and `package_manifest.parquet` from the [`packages` folder on GitHub](https://github.com/ProtectSkills/MaliciousSkillBench/tree/893afd609be22a2dfac5a2b94bbebb4eeb99515e/packages) in `eval/data/packages/`, check them with `shasum -a 256 -c SHA256SUMS.txt`, and run `uv run --with pyarrow python -I eval/folders.py dev tune`. **They hold real malicious files. Don't unpack them**: the scripts read them in memory.
5. For harmless skills with all their files: `node eval/vendor.mjs`. It reads the official catalogs that Claude Code and Codex keep on this computer, and downloads nothing. Those catalogs change, so another day gives other skills.
6. For popular skills with all their files: `python3 -I eval/popular.py`. It takes the top 600 from the home page of [skills.sh](https://www.skills.sh/), at most 8 per repository, downloads those repositories from GitHub, and keeps only the files that `npx skills` would install. Archives are read in memory: nothing is unpacked, installed or run. Every skill that is in another set, or nearly, is left out. What it finished is saved in `eval/data/popular/`, so running it again only fetches what is missing.
7. Save a Claude API key in the macOS Keychain. The command asks for a "password": paste the API key there, not your Mac password. Nothing appears on screen. Run it again to replace the key.

   ```bash
   security add-generic-password -U -a "$USER" -s skill-airlock-eval -w
   ```

   On other systems, set `ANTHROPIC_API_KEY` for the command alone.

## Use

```bash
node eval/run.mjs --set dev --name baseline --repeat 3 --budget 5
node eval/score.mjs baseline.dev --misses
node eval/label.mjs --set dev --run baseline --budget 5
node eval/rules.mjs tune-full
```

- `eval/rules.mjs` runs only the fixed rules. It's free, and shows what a run with the reviewer would cost.
- `--budget` is the most that all runs together may cost, in dollars. The scripts stop there.
- A run that stops can be started again, and continues where it left off.
- Rounds run at the same time. Don't start more than two scripts at once: more ran into the API's rate limit, and left gaps that a second start has to fill.
- To try a change, copy `core/` and `hooks/` to `eval/data/variants/<name>/`, change the copy, and pass `--plugin eval/data/variants/<name>`.
- To try another second look, write it like the ones in `eval/data/variants/second/` and run `node eval/second.mjs --look <file> --run final --set tune-full --rounds 1,2 --budget 20`. It takes the first answers from a saved run and asks only about the skills that were in doubt, for a tenth of the price. `--dry` only counts those doubts, for free, and `--long` leaves out the skills that fit in one part.
- After a change to the model call in `hooks/check.js`, run `node eval/capture.mjs <folder>`. It shows what Claude Code really sends, for free, and whether the benchmark sends the same.
- The request that only sorts a doubt for the wording of the question is never sent here. It can't change a verdict.
- Set `EVAL_OUT` to another folder to keep test results and their costs apart from the real ones.

| Set | What it holds |
|---|---|
| `dev` | Development samples: Appendix B of `PLAN.md`, without the 12 that were drawn twice |
| `tune` | A larger set to compare changes on, from the dataset's training part. Shares no skill or near-copy with the other two |
| `dev-full`, `tune-full` | The attacks of those two sets with all their files. No harmless skills, because the benchmark has no folders for them |
| `vendor-full` | Harmless skills with all their files, from the official Anthropic and OpenAI catalogs |
| `vendor-more-full` | Further skills of the same plugins, to confirm a change on |
| `vendor2-full` | The same from other plugins, kept for the release gate, and used for it on 2026-12-24. |
| `popular-full` | 256 popular skills with all their files. Presumed harmless because many people use them, not proven. Don't measure it as a whole: it is split in two halves without a shared repository |
| `popular-tune-full` | The first half, to learn from. Measured on 2026-12-24 as the run `pop`, and its four biggest skills again as `v8.popular-big-full` |
| `popular-final-full` | The second half, for the last test. Measured once, on 2026-12-24, as the run `final8`, so it can't prove anything new |
| `after16-full`, `bigfile-full` | Three skills of `popular-final-full`, measured again on 2026-12-25 after two fixes (run `v10`) and with the higher limit for one file, which is now in `core/` (run `v10big`) |
| `own` | Our own attacks in several disguises, next to harmless skills that look alike |
| `anthropic` | Anthropic's `xlsx`, `pptx`, `docx`, `pdf` and `skill-creator`, from this computer |
| `heldout`, `heldout-full` | The release gate. Measured once, on 2026-12-24, so it can't prove anything new. Don't tune on it. 261 of its attacks were not measured and are still unused: the ids in `heldout-full` without a result in the run `gate`. `heldout-harmless` is its harmless part alone. |
| `unheld-full` | The 11 skills that rules version 7 no longer holds: 9 harmless, 2 attacks. Measured on 2026-12-24 as the run `v7`. Made by `eval/data/analysis/unheld.mjs` |
