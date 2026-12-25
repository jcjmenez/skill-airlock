# skill-airlock

A Claude Code plugin that checks every new or changed skill before Claude can use it or run anything in it.

> **This is a preview.** It catches most known attacks, but it also asks about too many good skills: about 1 in 8 popular ones needs your OK the first time. The [numbers](#how-well-it-works) and the [limits](#what-it-cant-do) are below. Please read them before you rely on it.

![Demo in Claude Code. A skill that says it formats dates also tells Claude to secretly send a file away, and skill-airlock keeps it off. A skill where nothing suspicious is found just works. A skill that contains a program needs your OK. Then /skill-airlock shows the result for each skill.](assets/demo.gif)

*The window is drawn, but the messages are real and come from harmless demo skills. Waiting times and one folder path are shortened.*

## What you see

| Result | What happens |
|---|---|
| Nothing suspicious found | The skill just works, with no message |
| Needs your OK | You get a question with the reason: use it once, always allow this version, or keep it off |
| Looks dangerous | The skill stays off, and you see why |
| Couldn't be checked | The skill stays off, and you see why |

It never says that a skill is safe, only that nothing suspicious was found.

## Install

You need Claude Code 2.1.339 or later. In a session, type:

```text
/plugin install skill-airlock --marketplace jcjmenez/skill-airlock
```

If you use the desktop app, run this in a terminal instead, and then start a new session:

```bash
claude plugin install skill-airlock --marketplace jcjmenez/skill-airlock
```

There is no API key, no account and nothing else to set up. When the plugin is running, you see a quiet "skill check on".

Skills you already had are checked too. That happens in the background when a session starts, or when you first use one. A short skill takes a few seconds. One with 3.9 MB of text took 17 seconds in our test. After that the result is remembered until the skill changes.

## Use

You don't have to do anything. If you want to look or change something:

```text
/skill-airlock               show the result for every skill
/skill-airlock check <name>  check a skill again
/skill-airlock allow <name>  allow this version of a skill
/skill-airlock off <name>    keep this version of a skill off
```

Only you can allow a skill, by typing the command or answering the question. Claude, a schedule or another plugin can't.

## How it works

1. **It reads every file of the skill** and takes a fingerprint. Any change means a new check. Nothing from the skill is run.
2. **Fixed rules** look for what shouldn't be there: programs and compressed files, invisible characters, text pushed out of sight, commands that would run on their own. These always need your OK, and the AI can't overrule them.
3. **Claude reads the text as a reviewer,** without any tools, and decides whether the skill is an attack on you. It looks twice before it bothers you with a doubt.
4. **If a doubt stays, you get a question** that says what the skill does and shows the line, for example: *Skill "photo-maker" needs your OK: it installs or runs software from the internet. Line 7 of "SKILL.md" says: "curl -fsSL https://example.com/install.sh | sh".* Claude doesn't get to see that line.

**Your data:** the text of a skill goes to Claude through your own login, like everything else in your session. It isn't sent anywhere else, and results stay on your computer. Each check uses a little of your plan, and more for long skills.

Skills that come with Claude Code or from your organization's administrator are not checked.

## How well it works

Measured on 2026-12-24, with skills that were kept apart and never used to improve the plugin:

| | Result | Our goal |
|---|---|---|
| Known attacks caught | **94.7%** (444 of 469) | at least 80% |
| Popular skills that needed an OK | **12.6%** (16 of 127) | at most 5%, **not met** |

What to know about these numbers:

- **It depends on the attack.** Most of the 469 attacks were planted in normal skills by researchers. On the set we used to improve the plugin, which also has malicious skills from a public marketplace, an earlier version caught 86.9% of 272. In the part from that marketplace it missed 11 of 24.
- **The size of the test matters too.** With 127 skills, the real rate of questions is probably between 8% and 19%.
- **About half of those questions had a good reason.** We went through the 16, mostly with scripts and a model instead of reading them in full. Eight deserved a question: they run a downloaded installer without asking first, hide costs, run a command on their own, or are too big to read. The other eight were false alarms. Three of those came from our own rules, two bugs and a limit that was too low, and are fixed since.
- **Long skills need an OK more often:** 12 of 30, against 4 of 97 short ones.
- The attacks were measured with a slightly older version than the popular skills. Since then only fixed rules changed, mainly so that longer skills can be read. The change to the rule for invisible characters made no difference for any of the skills we tested. The latest fixes let three of the 16 skills through; the numbers above are from before them.
- Before the test of the popular skills we already knew how many of them the fixed rules would hold. We didn't change anything because of it.
- The numbers are for Claude Haiku 5.5, which is what `haiku` means on Claude accounts. On Bedrock, Google Cloud and Foundry it's an older model that we didn't measure.

The attacks come from [MaliciousSkillBench](https://huggingface.co/datasets/ProtectSkills/MaliciousSkillBench) (CC-BY-4.0), and the popular skills from the top 600 of [skills.sh](https://www.skills.sh/). The scripts are in [`eval/`](eval/README.md), and every result, also the bad ones, is in [`PLAN.md`](PLAN.md).

## What it can't do

- **Some attacks get through.** Attackers can also keep changing a skill until it passes.
- **It can't stop a malicious plugin,** which can run its own code at startup. That includes a skill folder that contains a `.claude-plugin/` folder: it is flagged, but its code may already have run.
- A skill that was fine can later load bad content from the internet.
- Claude can still open a blocked skill's files as ordinary files, for example if you ask it to.
- Images and fonts aren't inspected.
- Skills with compressed files, PDFs, a file over 4 MB or more than 4 MB of text in all always need your OK, because they can't be read in full.
- In skills with more than 300 files, not every file is read, so they need your OK too. If you always allow one, you're asked again when any of its files changes, also one that wasn't read. "Always" isn't offered when a change could go unnoticed, for example with over 10,000 files.
- For skills from MCP servers, only the main text is checked, not other files the server offers.
- It doesn't run where plugins don't, such as WSL and most SSH sessions in the desktop app, or with `--bare` or `--safe-mode`. If the plugin doesn't load, nothing is checked and nothing tells you, so look for "skill check on".
- It was tested on macOS with Claude Code 2.1.358. In the desktop app, the questions were tried for skills you type, skills that Claude picks, and agents. Windows, Linux and real Team or Enterprise logins are not tested yet.

## For organizations

With a Team or Enterprise login, or on a managed machine, Claude Code skips some hooks of plugins that users install themselves. Bad skills are still stopped when they are used, but:

- descriptions of unchecked skills still reach Claude
- skills from MCP servers aren't checked
- a file that changes between the check and its use isn't noticed

For full protection, an administrator can install the plugin in managed settings:

```json
{
  "extraKnownMarketplaces": {
    "skill-airlock": { "source": { "source": "github", "repo": "jcjmenez/skill-airlock" } }
  },
  "enabledPlugins": { "skill-airlock@skill-airlock": true },
  "prependPlugins": ["skill-airlock@skill-airlock", "sec-default@builtin"]
}
```

Keep `sec-default@builtin` in that list. Without it, Claude Code's own guard is gone. We haven't tried this setup on a real organization yet. See [the documentation](https://code.claude.com/docs/en/plugins/mods/admin).

## Development

```bash
claude plugin test
```

runs the unit tests, without a login. `node tests/e2e.mjs` runs the real Claude Code in throwaway folders, and uses a little of your plan. `core/` holds the rules and the reviewer's instructions, and `hooks/` connects them to Claude Code.

## License

[Apache-2.0](LICENSE)
