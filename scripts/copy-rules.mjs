// Each rule describes one kind of wording and the change a copy editor can make.
// Chinese matches inside a sentence. English matches whole words, including the listed inflections.
export const rules = [
	{
		category: '程序员用语',
		why: '这些词描述程序内部的设置和显示过程。',
		suggest: '写出具体应用、设置名或用户看到的结果，例如“在 Obsidian 中打开”或“使用默认字体”。',
		zh: /部署|宿主|引擎|回落|回退|渲染|降级|配置项键名/gu,
		en: /\b(?:deploy(?:s|ed|ing|ments?)?|host application|engines?|fallbacks?|fall back|falls back|fell back|render(?:s|ed|ing)?|hydrat(?:e[ds]?|ing|ion)|graceful degradation|configuration keys?)\b/giu,
	},
	{
		category: '程序员用语',
		why: '这些词描述数据处理；用户关心的是哪篇笔记、哪个属性和保存结果。',
		suggest: '按场景写“笔记属性”“保存笔记”或“重复添加时只保留一条”。',
		zh: /管道|幂等|防抖|节流|(?:反)?序列化|元数据|同步计划|容错|写回/gu,
		en: /\b(?:pipelines?|idempoten(?:t|ce|cy)|metadata|debounc(?:e[ds]?|ing)|throttl(?:e[ds]?|ing)|(?:de)?seriali[sz](?:e[ds]?|ing|ation)|sync plan|fault[- ]toleran(?:t|ce)|write[- ]back)\b/giu,
	},
	{
		category: 'AI 空话',
		why: '抽象的目标和收获没有说明用户能做什么。',
		suggest: '直接写动作和对象，例如“查看本周日程”或“按分类统计时长”。',
		zh: /沉淀|赋能|闭环|抓手|颗粒度|心智|全面掌控|深度洞察/gu,
		en: /\b(?:empower(?:s|ed|ing|ment)?|holistic(?:ally)?|unlock\s+your|deep insights?|take full control)\b/giu,
	},
	{
		category: 'AI 空话',
		why: '这些词承诺体验，却没有说明操作或结果。',
		suggest: '去掉体验承诺，保留动作，例如“添加待办”或“打开周记”。',
		zh: /无压力|一站式|丝滑体验|一眼就有|轻松搞定|开启高效/gu,
		en: /\b(?:seamless(?:ly)?|effortless(?:ly)?|frictionless|one[- ]stop|stress[- ]free)\b/giu,
	},
];
