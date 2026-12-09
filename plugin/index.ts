import type { PluginAPI } from '@ampcode/plugin'

export const description = 'Renders HTML/CSS animations and web pages into videos with chrome-video-recorder.'

// Amp does not scan skills/ on its own; the other agents read it from plugin.json's folder.
export default async function (amp: PluginAPI) {
	await amp.registerSkill({ path: 'skills/render-video' })
	await amp.registerSkill({ path: 'skills/author-video' })
}
