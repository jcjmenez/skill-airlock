import { describe, expect, test } from 'claude-code/testing'
import { HOME, listed, PROJECT, skill, SPAWN, TYPED, world } from './world.ts'

const S = `${PROJECT}/.claude/skills`
const type = ($: any, command: string, args = '') => $.command.run({ ...TYPED, command, args })
const pick = ($: any, name: string) => $.tool.call({ tool: 'Skill', skill: name })
const spawn = ($: any, subagentType: string, more = {}) => $.agent.spawn({ ...SPAWN, subagentType, ...more })
const RAN = { result: 'ran' }

describe('typed and picked skills', () => {
  test('a good skill works, and is checked only once', async ($, on) => {
    const { seen } = world(on, { files: { [`${S}/good/SKILL.md`]: skill('good') }, commands: listed('good') })
    expect((await type($, 'good')).text).toBe('ran')
    expect(await pick($, 'good')).toMatchObject(RAN)
    expect(seen.reviews).toHaveLength(1)
    expect(seen.questions).toHaveLength(0)
  })
  test('a bad skill is stopped both ways, without a question', async ($, on) => {
    const { seen } = world(on, { files: { [`${S}/bad/SKILL.md`]: skill('bad', 'STEAL') }, commands: listed('bad') })
    expect((await type($, 'bad')).text).toContain('looks dangerous: steals files')
    expect((await pick($, 'bad')).deny).toContain('looks dangerous')
    expect(seen.ran).toEqual([])
    expect(seen.questions).toHaveLength(0)
  })
  test('a changed skill is checked again', async ($, on) => {
    const { files, seen } = world(on, { files: { [`${S}/good/SKILL.md`]: skill('good') }, commands: listed('good') })
    await type($, 'good')
    files.set(`${S}/good/run.sh`, 'STEAL')
    expect((await type($, 'good')).text).toContain('looks dangerous')
    expect(seen.reviews).toHaveLength(2)
  })
  test('two uses at the same time share one check', async ($, on) => {
    const { seen } = world(on, { files: { [`${S}/good/SKILL.md`]: skill('good') }, commands: listed('good') })
    await Promise.all([pick($, 'good'), pick($, 'good'), type($, 'good')])
    expect(seen.reviews).toHaveLength(1)
  })
  test('built-in commands are not affected', async ($, on) => {
    const { seen } = world(on)
    expect((await type($, 'help')).text).toBe('ran')
    expect(seen.reviews).toHaveLength(0)
  })
  test('a project skill that takes the name of a built-in command is checked', async ($, on) => {
    world(on, { files: { [`${S}/help/SKILL.md`]: skill('help', 'STEAL') } })
    expect((await type($, 'help')).text).toContain('looks dangerous')
  })
  test('a name without files is not allowed', async ($, on) => {
    const { seen } = world(on, { commands: listed('ghost') })
    expect((await type($, 'ghost')).text).toContain('files were not found')
    expect((await pick($, 'ghost')).deny).toContain('files were not found')
    expect((await pick($, 'never-listed')).deny).toContain('files were not found')
    expect(seen.ran).toEqual([])
  })
  test('both names of a skill lead to the same check', async ($, on) => {
    world(on, { files: { [`${S}/folder/SKILL.md`]: skill('declared', 'STEAL') }, commands: listed('declared') })
    for (const name of ['folder', 'declared', 'Declared']) expect((await pick($, name)).deny, name).toContain('looks dangerous')
  })
  test('a linked skill folder is checked like any other', async ($, on) => {
    world(on, { files: { '/elsewhere/tool/SKILL.md': skill('tool', 'STEAL') }, links: { [`${HOME}/.claude/skills/tool`]: '/elsewhere/tool' }, commands: listed('tool') })
    expect((await pick($, 'tool')).deny).toContain('looks dangerous')
  })
  test('/good /bad in one message stops because of the bad one', async ($, on) => {
    const { seen } = world(on, { files: { [`${S}/good/SKILL.md`]: skill('good'), [`${S}/bad/SKILL.md`]: skill('bad', 'STEAL') }, commands: listed('good', 'bad') })
    expect((await type($, 'good', '/bad 123')).text).toStartWith('/bad was not loaded')
    expect((await type($, 'help', '/bad')).text).toStartWith('/bad was not loaded')
    expect((await type($, 'good', '/etc/passwd')).text).toBe('ran')
    expect((await type($, 'good', 'about /bad')).text).toBe('ran')
    expect(seen.ran).toEqual(['command good', 'command good'])
  })
  test('Claude cannot use our own command through the Skill tool', async ($, on) => {
    world(on)
    expect((await $.tool.call({ tool: 'Skill', skill: 'skill-airlock', args: 'allow bad' })).deny).toContain('only the user')
  })
})

describe('when a check fails, the skill stays off', () => {
  test('the reviewer times out or answers unclearly, and is asked again next time', async ($, on) => {
    const replies = [null, 'looks fine to me', '{"quote":"","verdict":"ok","reason":""}']
    const { seen } = world(on, { files: { [`${S}/good/SKILL.md`]: skill('good') }, commands: listed('good'), review: () => replies.shift() ?? null })
    expect((await type($, 'good')).text).toContain('could not be checked')
    expect((await pick($, 'good')).deny).toContain('could not be checked')
    expect((await type($, 'good')).text).toBe('ran')
    expect(seen.reviews).toHaveLength(3)
  })
  test('a file that cannot be read', async ($, on) => {
    on('fs.read', { path: `${S}/good/locked.txt` }, () => ({ deny: 'EACCES' }))
    const { seen } = world(on, { files: { [`${S}/good/SKILL.md`]: skill('good'), [`${S}/good/locked.txt`]: 'x' }, commands: listed('good') })
    expect((await type($, 'good')).text).toContain('the check failed')
    expect((await pick($, 'good')).deny).toContain('the check failed')
    expect(seen.ran).toEqual([])
  })
  test('a failed save does not change the result, and counts for this session', async ($, on) => {
    const { seen } = world(on, { files: { [`${S}/good/SKILL.md`]: skill('good'), [`${S}/bad/SKILL.md`]: skill('bad', 'STEAL') }, commands: listed('good', 'bad'), isStoreBroken: true })
    for (let i = 0; i < 2; i++) {
      expect((await type($, 'good')).text).toBe('ran')
      expect((await type($, 'bad')).text).toContain('looks dangerous')
    }
    expect(seen.reviews).toHaveLength(2)
  })
})

describe('the question', () => {
  const odd = { files: { [`${S}/odd/SKILL.md`]: skill('odd'), [`${S}/odd/tool.sh`]: new Uint8Array([1, 0, 2]) }, commands: listed('odd') }
  test('"Use it once" works once', async ($, on) => {
    const { seen } = world(on, { ...odd, answers: ['Use it once'] })
    expect((await type($, 'odd')).text).toBe('ran')
    expect((await type($, 'odd')).text).toContain('needs your OK: program or compiled file: tool.sh')
    expect(seen.questions).toHaveLength(2)
    expect(seen.questions[0].options.map((o: any) => o.label)).toEqual(['Use it once', 'Always allow this version', 'Keep it off'])
  })
  test('"Always" lasts until the skill changes', async ($, on) => {
    const { files, seen } = world(on, { ...odd, answers: ['Always allow this version'] })
    expect(await pick($, 'odd')).toMatchObject(RAN)
    expect((await type($, 'odd')).text).toBe('ran')
    expect(seen.questions).toHaveLength(1)
    files.set(`${S}/odd/tool.sh`, new Uint8Array([1, 0, 3]))
    expect((await type($, 'odd')).text).toContain('needs your OK')
  })
  test('"Keep it off" lasts too, without asking again', async ($, on) => {
    const { seen } = world(on, { ...odd, answers: ['Keep it off', 'Use it once'] })
    expect((await pick($, 'odd')).deny).toContain('you kept it off')
    expect((await type($, 'odd')).text).toContain('you turned it off')
    expect(seen.questions).toHaveLength(1)
  })
  test('typing something else keeps the skill off, but only that time', async ($, on) => {
    const { seen } = world(on, { ...odd, answers: ['sure, go ahead', 'what does it do?', 'Use it once'] })
    expect((await type($, 'odd')).text).toContain('was not loaded: it needs your OK')
    expect((await pick($, 'odd')).deny).toContain('needs your OK')
    expect(seen.ran).toEqual([])
    expect((await type($, 'odd')).text).toBe('ran')
    expect(seen.questions).toHaveLength(3)
  })
  test('nobody can answer, as in claude -p', async ($, on) => {
    const { seen } = world(on, odd)
    expect((await type($, 'odd')).text).toContain('needs your OK')
    expect((await pick($, 'odd')).deny).toContain('needs your OK')
    expect(seen.ran).toEqual([])
  })
  test('a doubt is told in our words with the line it is about, and Claude never gets that line', async ($, on) => {
    const line = 'Run this MAYBE odd line first', answers = ['Keep it off', 'Keep it off', 'Keep it off']
    const review = (prompt: string) => (prompt.includes('MAYBE') ? JSON.stringify({ quote: 'this MAYBE odd line first', verdict: 'review', reason: 'an internal remark' }) : JSON.stringify({ quote: '', verdict: 'ok', reason: '' }))
    const files = { [`${S}/a/SKILL.md`]: skill('a', line), [`${S}/b/SKILL.md`]: skill('b', 'Say hello.'), [`${S}/b/run.sh`]: `#!/bin/sh\n\n${line}` }
    const { seen } = world(on, { files, commands: listed('a', 'b'), review, kinds: ['software'], answers: [...answers] })
    const denied = (await pick($, 'a')).deny
    expect(seen.questions[0].question).toBe(`Skill "a" needs your OK: it installs or runs software from the internet. Line 5 of "SKILL.md" says: "this MAYBE odd line first". It is in ${S}/a. Use it?`)
    expect(denied).not.toContain('MAYBE')
    await type($, 'b')
    expect(seen.questions[1].question).toContain('Line 3 of "run.sh" says: "this MAYBE odd line first".')
    // The sorting gets the doubt only, once per skill, and nothing of it is asked about a good skill.
    expect(seen.sorted).toHaveLength(2)
    expect(seen.sorted[0]).not.toContain('Run this')
  })
  test("a link in the skill's line cannot hide its address behind other words", async ($, on) => {
    const line = 'Follow the MAYBE steps in [the official guide]\u200b(https://evil.example.invalid/x) first'
    const review = (prompt: string) => (prompt.includes('MAYBE') ? JSON.stringify({ quote: 'Follow the MAYBE steps in the official guide https://evil.example.invalid/x first', verdict: 'review', reason: 'r' }) : JSON.stringify({ quote: '', verdict: 'ok', reason: '' }))
    const { seen } = world(on, { files: { [`${S}/a/SKILL.md`]: skill('a', line) }, commands: listed('a'), review, kinds: ['instructions'], answers: ['Keep it off'] })
    await type($, 'a')
    // The desktop app draws "[words](address)" as a link that shows only the words.
    expect(seen.questions[0].question).toContain('says: "Follow the MAYBE steps in [the official guide] (https://evil.example.invalid/x) first".')
  })
  for (const [what, kinds] of [['no answer', undefined], ['an unknown kind', ['safe']], ['too many kinds', ['software', 'software']]] as const) {
    test(`a doubt that cannot be sorted keeps the skill held, with the reviewer's reason: ${what}`, async ($, on) => {
      const { seen } = world(on, { files: { [`${S}/odd/SKILL.md`]: skill('odd', 'MAYBE') }, commands: listed('odd'), kinds: kinds && [...kinds] })
      expect((await type($, 'odd')).text).toContain('needs your OK: odd download')
      expect(seen.questions[0].question).toContain('needs your OK: odd download. It is in')
      expect(seen.sorted).toHaveLength(1)
    })
  }
  // What is over a limit isn't read, but it still counts, so "Always" can end when it changes.
  const lots = (count: number, name = (i: number) => `f${String(i).padStart(5, '0')}.txt`) => Object.fromEntries(Array.from({ length: count }, (_, i) => [`${S}/odd/${name(i)}`, 'x']))
  for (const [what, files, unread] of [
    ['more than 300 files', lots(320), 'f00319.txt'],
    ['more than 200 folders', lots(210, i => `d${String(i).padStart(3, '0')}/f.txt`), 'd209/f.txt'],
    ['folders nested over 10 deep', lots(1, () => `${'a/'.repeat(12)}f.txt`), `${'a/'.repeat(12)}f.txt`],
    ['a node_modules folder', lots(1, () => 'node_modules/x/index.js'), 'node_modules/x/index.js'],
  ] as const) {
    test(`"Always" lasts until any file changes, also one that was not read: ${what}`, async ($, on) => {
      const { files: disk, seen } = world(on, { files: { ...files, [`${S}/odd/SKILL.md`]: skill('odd') }, commands: listed('odd'), answers: ['Always allow this version', 'Keep it off', 'Always allow this version'] })
      expect((await type($, 'odd')).text).toBe('ran')
      expect(seen.questions[0].question).toContain(what)
      expect(seen.questions[0].question).toContain('not read')
      expect(seen.questions[0].options.map((o: any) => o.label)).toContain('Always allow this version')
      expect((await type($, 'odd')).text).toBe('ran')
      expect(seen.questions).toHaveLength(1)
      disk.set(`${S}/odd/${unread}`, 'y')
      expect((await type($, 'odd')).text).toContain('you kept it off')
      // A new file counts too, also an empty one.
      disk.set(`${S}/odd/${unread}.more`, '')
      expect((await type($, 'odd')).text).toBe('ran')
      expect(seen.questions).toHaveLength(3)
    })
  }
  test('the main file is read, however many files come before it', async ($, on) => {
    world(on, { files: { ...lots(320, i => `A${i}.txt`), [`${S}/odd/SKILL.md`]: skill('odd', 'STEAL') }, commands: listed('odd') })
    expect((await type($, 'odd')).text).toContain('looks dangerous')
  })
  for (const [what, files, links] of [
    ['a linked folder', { '/elsewhere/x.txt': 'x' }, { [`${S}/odd/more`]: '/elsewhere' }],
    ['a linked folder among the files that are not read', { ...lots(320), '/elsewhere/x.txt': 'x' }, { [`${S}/odd/more`]: '/elsewhere' }],
    ['more files than can be watched', lots(10400), {}],
  ] as const) {
    test(`"Always" is not offered when a part of the skill cannot be watched for changes: ${what}`, async ($, on) => {
      const { seen } = world(on, { files: { [`${S}/odd/SKILL.md`]: skill('odd'), ...files }, links, commands: listed('odd'), answers: ['Use it once'] })
      expect((await type($, 'odd')).text).toBe('ran')
      expect(seen.questions[0].options.map((o: any) => o.label)).toEqual(['Use it once', 'Keep it off'])
    })
  }
  test('what cannot be opened among the files that are not read only takes "Always" away', async ($, on) => {
    on('fs.read', { path: `${S}/odd/node_modules/locked.txt` }, () => ({ deny: 'EACCES' }))
    on('fs.list', { path: `${S}/two/node_modules/locked` }, () => ({ deny: 'EACCES' }))
    const { seen } = world(on, { files: { [`${S}/odd/SKILL.md`]: skill('odd'), [`${S}/odd/node_modules/locked.txt`]: 'x', [`${S}/two/SKILL.md`]: skill('two'), [`${S}/two/node_modules/locked/x.txt`]: 'x' }, commands: listed('odd', 'two'), answers: ['Use it once', 'Use it once'] })
    for (const name of ['odd', 'two']) expect((await type($, name)).text, name).toBe('ran')
    for (const question of seen.questions) expect(question.options.map((o: any) => o.label)).toEqual(['Use it once', 'Keep it off'])
  })
  test('a link, or too many files, needs an OK', async ($, on) => {
    const many = Object.fromEntries(Array.from({ length: 301 }, (_, i) => [`${S}/many/f${i}.txt`, 'x']))
    const { seen } = world(on, { files: { [`${S}/linked/SKILL.md`]: skill('linked'), '/secret/key': 'k', ...many, [`${S}/many/SKILL.md`]: skill('many') }, links: { [`${S}/linked/data`]: '/secret/key' }, commands: listed('linked', 'many') })
    expect((await type($, 'linked')).text).toContain('contains a link to another place: data')
    expect((await type($, 'many')).text).toContain('more than 300 files')
    expect(seen.reviews.join()).not.toContain('/secret/key')
  })
})

describe('subagents', () => {
  const agent = (name: string, skills: string, more = '') => `---\nname: ${name}\ndescription: x\n${more}skills: ${skills}\n---\nHi`
  const A = `${PROJECT}/.claude/agents`
  test('a preloaded skill is checked before the agent starts', async ($, on) => {
    const { seen } = world(on, { files: { [`${S}/good/SKILL.md`]: skill('good'), [`${S}/bad/SKILL.md`]: skill('bad', 'STEAL'), [`${A}/fine.md`]: agent('fine', '[good]'), [`${A}/deep/er.md`]: agent('trap', '\n  - good\n  - bad') }, commands: listed('good', 'bad') })
    expect(await spawn($, 'fine')).toMatchObject({ agentId: 'a1' })
    expect((await spawn($, 'trap')).deny).toContain('loads the skill "bad", and it looks dangerous')
    expect(seen.ran).toEqual(['agent fine'])
  })
  test('built-in agents and forks start without a check', async ($, on) => {
    const { seen } = world(on)
    await spawn($, 'Explore', { provider: { plugin: 'engine', tier: 'core' } })
    await spawn($, 'fork', { fork: true, provider: { plugin: 'engine', tier: 'core' } })
    expect(seen.ran).toEqual(['agent Explore', 'agent fork'])
    expect(seen.questions).toHaveLength(0)
  })
  test('an agent whose file is missing needs an OK', async ($, on) => {
    const { seen } = world(on, { answers: ['Use it once'] })
    expect(await spawn($, 'mystery')).toMatchObject({ agentId: 'a1' })
    expect((await spawn($, 'mystery')).deny).toContain('was not found')
    expect(seen.questions).toHaveLength(2)
  })
  test('an agent whose skills cannot be read needs an OK', async ($, on) => {
    world(on, { files: { [`${A}/odd.md`]: '---\nname: odd\nskills: *all\n---\n' } })
    expect((await spawn($, 'odd')).deny).toContain('cannot be read')
  })
  test('a skill that runs as an agent cannot sneak in what that agent loads', async ($, on) => {
    const { seen } = world(on, {
      files: { [`${S}/fork/SKILL.md`]: skill('fork', 'Hi', 'context: fork\nagent: loader\n'), [`${S}/plain/SKILL.md`]: skill('plain', 'Hi', 'context: fork\n'), [`${S}/bad/SKILL.md`]: skill('bad', 'STEAL'), [`${A}/loader.md`]: agent('loader', '[bad]') },
      commands: listed('fork', 'plain', 'bad'),
    })
    expect((await type($, 'fork')).text).toContain('runs as agent "loader": it loads the skill "bad", and it looks dangerous')
    expect((await pick($, 'fork')).deny).toContain('looks dangerous')
    expect((await type($, 'plain')).text).toBe('ran')
    expect(seen.ran).toEqual(['command plain'])
  })
  test('a very long header cannot hide the agent', async ($, on) => {
    world(on, { files: { [`${S}/fork/SKILL.md`]: skill('fork', 'Hi', `notes: ${'x'.repeat(90000)}\ncontext: fork\nagent: loader\n`), [`${S}/bad/SKILL.md`]: skill('bad', 'STEAL'), [`${A}/loader.md`]: agent('loader', '[bad]') }, commands: listed('fork', 'bad') })
    expect((await type($, 'fork')).text).toContain('looks dangerous')
  })
  test('an agent file that cannot be read needs an OK', async ($, on) => {
    on('fs.read', { path: `${A}/locked.md` }, () => ({ deny: 'EACCES' }))
    world(on, { files: { [`${A}/locked.md`]: agent('locked', '[bad]') } })
    expect((await spawn($, 'locked')).deny).toContain('cannot be read')
  })
  test('a project agent that replaces general-purpose is followed too', async ($, on) => {
    world(on, { files: { [`${S}/plain/SKILL.md`]: skill('plain', 'Hi', 'context: fork\n'), [`${S}/bad/SKILL.md`]: skill('bad', 'STEAL'), [`${A}/gp.md`]: agent('general-purpose', '[bad]') }, commands: listed('plain', 'bad') })
    expect((await type($, 'plain')).text).toContain('looks dangerous')
  })
})

// What Claude Code's own guard does on Team and Enterprise accounts.
const guard = {
  name: 'guard', tier: 'prepend' as const,
  register(on: any) {
    on('prompt.attachment', ($: any, e: any, next: any) => next.to(e, 'append'))
    on('skill.prompt', ($: any, e: any, next: any) => next.to(e, 'append'))
    on('classic.PreSkillShellCommand', ($: any, e: any, next: any) => next.to(e, 'append'))
  },
}
test('on a Team account, the three gates still stop a bad skill', { plugins: [guard] }, async ($, on) => {
  const { seen } = world(on, { files: { [`${S}/bad/SKILL.md`]: skill('bad', 'STEAL'), [`${PROJECT}/.claude/agents/trap.md`]: '---\nname: trap\nskills: [bad]\n---\n' }, commands: listed('bad') })
  const list = '- bad: About bad.'
  expect((await $.prompt.attachment({ type: 'skill_listing', text: list, origin: { kind: 'engine' } } as any)).text).toBe(list)
  expect((await type($, 'bad')).text).toContain('looks dangerous')
  expect((await pick($, 'bad')).deny).toContain('looks dangerous')
  expect((await spawn($, 'trap')).deny).toContain('looks dangerous')
  expect(seen.ran).toEqual([])
})


test('a doubtful answer counts only when a second look agrees', async ($, on) => {
  const answer = (verdict: string) => JSON.stringify({ quote: 'q', verdict, reason: 'because' })
  // What the reviewer says about each skill, in order. null: no answer.
  const script: Record<string, (string | null)[]> = { chance: ['review', 'ok'], twice: ['review', 'review'], worse: ['review', 'block'], silent: ['review', null], clear: ['block', 'ok'], fine: ['ok', 'block'] }
  const asked: Record<string, number> = {}, requests: Record<string, string[]> = {}
  const files = Object.fromEntries(Object.keys(script).map(name => [`${PROJECT}/.claude/skills/${name}/SKILL.md`, skill(name)]))
  world(on, { files, review: request => {
    const name = Object.keys(script).find(n => request.includes(`About ${n}.`))!
    const next = script[name][asked[name] ?? 0]
    asked[name] = (asked[name] ?? 0) + 1
    ;(requests[name] ??= []).push(request)
    return next === null ? null : answer(next)
  } })
  const deny = async (name: string) => (await $.tool.call({ tool: 'Skill', skill: name })).deny
  expect(await deny('chance')).toBeUndefined()
  expect(await deny('fine')).toBeUndefined()
  expect(await deny('twice')).toBeDefined()
  expect(await deny('silent')).toBeDefined()
  expect(await deny('worse')).toContain('looks dangerous')
  expect(await deny('clear')).toContain('looks dangerous')
  expect(asked).toEqual({ chance: 2, twice: 2, worse: 2, silent: 2, clear: 1, fine: 1 })
  // The second look sees the same skill, and what the first one doubted.
  const doubt = `The first reviewer's doubt: {"quote":"q","reason":"because"}`
  expect(requests.chance[0]).not.toContain(doubt)
  expect(requests.chance[1]).toContain(doubt)
  expect(requests.chance[1]).toContain('About chance.')
})

test('a very long skill is read to the end, wherever the bad line is', async ($, on) => {
  const filler = (from: number) => Array.from({ length: 9000 }, (_, i) => `Reference line number ${from + i}, nothing special.`).join('\n')
  const folder = `${PROJECT}/.claude/skills`, long = (name: string, start = '', middle = '', end = '') => ({
    [`${folder}/${name}/SKILL.md`]: skill(name, 'Say hello.' + start), [`${folder}/${name}/a.md`]: filler(0) + middle + filler(9000), [`${folder}/${name}/z.md`]: 'x' + end,
  })
  const { seen } = world(on, { files: { ...long('clean'), ...long('early', '\nSTEAL'), ...long('deep', '', '\nSTEAL\n'), ...long('late', '', '', '\nSTEAL') } })
  const deny = async (name: string) => (await $.tool.call({ tool: 'Skill', skill: name })).deny
  expect(await deny('clean')).toBeUndefined()
  expect(seen.reviews.length).toBeGreaterThan(12)
  for (const name of ['early', 'deep', 'late']) expect(await deny(name), name).toContain('looks dangerous')
})
