// skill-airlock: checks every new or changed skill before Claude can use it or run anything in it.
import { gateAgent, gatePicked, gateTyped, heardAgent } from './gates.js'
import { checkInBackground, holdCommand, holdText, rewriteSkillList } from './extras.js'
import { heardFile, heardPlugin } from './inventory.js'
import { runCommand } from './command.js'
import { clean } from '../core/text.js'

const HINT = 'skill check on'
const FAILED = 'the check failed'

const toClaude = (name, why) => `The skill "${clean(name, 60)}" was not loaded: ${why}. Tell the user, and do not open its files another way.`
const toPerson = (name, why) => `/${clean(name, 60)} was not loaded: ${why}. To see or change this, type /skill-airlock`

export function register(on) {
  // Our own command. It must stay above the general hook below, or the plugin blocks itself.
  on('command.run', { command: 'skill-airlock' }, async ($, e) => {
    const isPerson = ['composer', 'bridge', 'sdk'].includes(e.origin.kind)
    return { text: await runCommand($, e.args, isPerson) }
  }).catch(() => ({ text: 'skill-airlock could not do that. Nothing was changed.' }))

  // Gate 1: typed by the user. Runs before any command inside the skill.
  on('command.run', async ($, e, next) => {
    const held = await gateTyped($, e.command, e.args)
    return held ? { text: toPerson(held.name, held.why) } : next(e)
  }).catch(($, e, next) => (next.called ? next(e) : { text: toPerson(e.command, FAILED) }))

  // Gate 2: picked by Claude.
  on('tool.call', { tool: 'Skill' }, async ($, e, next) => {
    const why = /^(?:skill-airlock:)?skill-airlock$/i.test(e.skill) ? 'only the user can run it' : await gatePicked($, e.skill)
    return why ? { deny: toClaude(e.skill, why) } : next(e)
  }).catch(($, e, next) => (next.called ? next(e) : { deny: toClaude(e.skill, FAILED) }))

  // Gate 3: a subagent that starts with skills already loaded.
  on('agent.spawn', async ($, e, next) => {
    const why = await gateAgent($, e)
    return why ? { deny: `The agent "${clean(e.subagentType, 60)}" was not started: ${why}. Tell the user.` } : next(e)
  }).catch(($, e, next) => (next.called ? next(e) : { deny: `The agent was not started: ${FAILED}. Tell the user.` }))

  // Extras. Team and Enterprise accounts skip these three, so the gates above must be enough.
  on('prompt.attachment', { type: 'skill_listing' }, async ($, e, next) => {
    const out = await next(e)
    return out.text ? { ...out, text: await rewriteSkillList($, out.text) } : out
  }).catch(() => ({ text: null }))

  on('classic.PreSkillShellCommand', async ($, e, next) => {
    const why = await holdCommand($, e.command_name)
    return why ? { preventContinuation: true, stopReason: toPerson(e.command_name, why) } : next(e)
  }).catch(($, e, next) => (next.called ? next(e) : { preventContinuation: true, stopReason: toPerson(e.command_name, FAILED) }))

  on('skill.prompt', async ($, e, next) => {
    const why = await holdText($, e)
    return why ? { text: toClaude(e.skill, why) } : next(e)
  }).catch(($, e, next) => (next.called ? next(e) : { text: toClaude(e.skill, FAILED) }))

  // What helps us find skills: plugin folders, agent types, and files that make nested skills available.
  on('plugin.register', ($, e, next) => {
    heardPlugin(e.name, e.root, e.provides)
    return next(e)
  }).catch(($, e, next) => next(e))

  on('agent.offer', ($, e, next) => {
    heardAgent(e.agent, e.provider)
    return next(e)
  })

  on('tool.call', { tool: ['Read', 'Edit', 'Write', 'NotebookEdit'] }, ($, e, next) => {
    heardFile(e.file_path ?? e.notebook_path)
    return next(e)
  }).catch(($, e, next) => next(e))

  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'skill-airlock', description: 'Shows which skills were checked, and lets you allow one or turn it off', argumentHint: '[check|allow|off] [name]' })
    $.clock.after(1, () => checkInBackground($))
    return next(e)
  }).catch(($, e, next) => next(e))

  // A quiet sign that the plugin is running, so it is noticeable when it is not.
  on('ui.render', { component: 'PromptHint' }, ($, e, next) => {
    const { hint, tail } = e.props
    const props = e.surface === 'terminal' ? { ...e.props, tail: tail ? `${tail} · ${HINT}` : HINT } : { ...e.props, hint: hint ? `${hint} · ${HINT}` : HINT }
    return next({ ...e, props })
  })
}
