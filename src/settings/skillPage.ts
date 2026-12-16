// 「AI 助手」子页面（连接页签）：Obsidian 1.13+ 原生声明式子页面（type: 'page'），在设置所在的窗口里打开、标题栏自带返回。
// 不用 Modal：Obsidian 1.15 的设置可以开在独立窗口里，Modal 会开到主窗口、被设置窗口挡住（Item 141 真机实拍）。
// 三段从最简单到进阶，参照 Obsidian 社区插件设置行和 Raycast 扩展的复制命令行。
import { Notice, type Setting, type SettingDefinitionItem, type SettingGroupItem } from 'obsidian';
import { t } from '../i18n';

export const SKILL_URL = 'https://github.com/Lynn-x/LexDays/tree/main/skills/lexdays';
export const SKILL_COMMAND = 'npx skills add Lynn-x/LexDays --skill lexdays';
export const SKILL_ZIP_URL = 'https://github.com/Lynn-x/LexDays/releases/latest/download/lexdays-skill.zip';
const COPIED_MS = 2000;

/** 发给 AI 工具的一句话，跟随界面语言；链接本身不翻译。 */
export function skillPrompt(): string {
	return t('帮我安装这个 LexDays Skill：{url}', { url: SKILL_URL });
}

/** 写进按钮所在窗口的剪贴板：没有焦点的窗口写剪贴板会被拒绝。 */
export async function copyText(win: Window, text: string, done: string): Promise<boolean> {
	try {
		await win.navigator.clipboard.writeText(text);
		new Notice(done);
		return true;
	} catch {
		new Notice(t('无法复制，请手动选中文字复制'));
		return false;
	}
}

/** 一行：标题 + 可选中的那句话 + 复制按钮（label、done 传已翻译的文字）；复制成败都在按钮原处显示，设置开在独立窗口时也看得到结果。 */
function copyRow(name: string, text: () => string, label: string, done: string, cta: boolean): SettingGroupItem {
	return { name, render: (setting: Setting) => {
		setting.descEl.createEl('code', { cls: 'lp-skill-code', text: text() });
		setting.addButton((button) => {
			button.setButtonText(label);
			if (cta) button.setCta();
			button.onClick(async () => {
				const el = button.buttonEl;
				const win = el.ownerDocument.defaultView ?? window;
				button.setButtonText(await copyText(win, text(), done) ? t('已复制') : t('无法复制'));
				win.setTimeout(() => button.setButtonText(label), COPIED_MS);
			});
		});
	} };
}

/** 连接页签「其他连接」的第一行；点开是同一窗口里的子页面。 */
export function skillPage(): SettingDefinitionItem {
	return {
		type: 'page',
		name: t('AI 助手'),
		desc: t('让 AI 工具把项目、日程和愿望写进手账'),
		items: [{ type: 'group', heading: t('安装 Skill'), items: [
			copyRow(t('直接发给你的 AI 工具'), skillPrompt, t('复制指令'), t('已复制，发给你的 AI 工具即可安装'), true),
			copyRow(t('用终端安装'), () => SKILL_COMMAND, t('复制命令'), t('已复制终端命令'), false),
			{ name: t('手动下载'), desc: t('解压后放进 AI 工具的 Skills 文件夹'), render: (setting: Setting) => {
				setting.addButton((button) => button.setButtonText(t('下载压缩包（zip）')).onClick(() => {
					(button.buttonEl.ownerDocument.defaultView ?? window).open(SKILL_ZIP_URL);
				}));
			} },
		] }],
	};
}
