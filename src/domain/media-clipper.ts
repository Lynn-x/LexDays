// 官方 Obsidian Web Clipper 的模板（设置 → 连接 →「书影音剪藏模板」导出）：
// 豆瓣读书、豆瓣电影、豆瓣音乐、小宇宙单集各一个，按网址自动套用，存到书影音文件夹下对应的子文件夹。
// 属性名与 src/domain/media.ts 的识别规则一致，不装任何第三方插件也能在书影音视图里直接显示。
import { getLang, storageDefaults, t } from '../i18n';
import type { MediaKind } from './media';

export interface ClipperProperty { name: string; value: string; type: 'text' | 'multitext' | 'number' | 'date' | 'datetime' | 'checkbox' }
export interface ClipperTemplate {
	schemaVersion: '0.1.0';
	name: string;
	behavior: 'create';
	noteNameFormat: string;
	path: string;
	triggers: string[];
	properties: ClipperProperty[];
	noteContentFormat: string;
}

interface Source { id: string; name: string; kind: MediaKind; sub: string; folder: string; triggers: string[]; type: string; status: string;
	title: string; creator: [string, string]; cover: string; intro: string; extra: ClipperProperty[] }

/** 双链与 Dataview 索引块都是可选的：没装 Dataview 时代码块原样显示，不影响 LexDays */
function body(source: Source): string {
	return [
		`![]({{${source.cover === '{{image}}' ? 'image' : source.cover.replace(/^\{\{|\}\}$/g, '')}}})`,
		'',
		`> {{${source.intro.replace(/^\{\{|\}\}$/g, '')}}}`,
		'',
		'## 划线',
		'',
		'## 记录',
		'',
		'```dataview',
		'LIST WITHOUT ID file.link + " · " + file.day',
		'FROM [[]]',
		'WHERE file.day',
		'SORT file.day DESC',
		'```',
		'',
	].join('\n');
}

const SOURCES = (folder: string): Source[] => [
	{
		id: 'douban-book', name: '豆瓣读书', kind: 'book', sub: '书', folder, type: 'book', status: '想读',
		triggers: ['https://book.douban.com/subject/'],
		title: '{{selector:h1 span|first|trim}}',
		creator: ['作者', '{{selector:#info a|first|trim}}'],
		cover: '{{selector:#mainpic img?src|first}}',
		intro: '{{selector:#link-report .intro p|join:"\\n"|trim}}',
		extra: [{ name: '评分', value: '', type: 'number' }, { name: 'ISBN', value: '{{selector:#info|replace:"/[\\s\\S]*ISBN:\\s*(\\d+)[\\s\\S]*/":"$1"|trim}}', type: 'text' }],
	},
	{
		id: 'douban-movie', name: '豆瓣电影', kind: 'screen', sub: '影视', folder, type: 'movie', status: '想看',
		triggers: ['https://movie.douban.com/subject/'],
		title: '{{selector:h1 span[property="v:itemreviewed"]|first|trim}}',
		creator: ['导演', '{{selector:a[rel="v:directedBy"]|join:" / "}}'],
		cover: '{{selector:#mainpic img?src|first}}',
		intro: '{{selector:span[property="v:summary"]|first|trim}}',
		extra: [{ name: '评分', value: '', type: 'number' }, { name: '上映', value: '{{selector:span[property="v:initialReleaseDate"]|first|trim}}', type: 'text' }],
	},
	{
		id: 'douban-music', name: '豆瓣音乐', kind: 'music', sub: '音乐', folder, type: 'music', status: '想听',
		triggers: ['https://music.douban.com/subject/'],
		title: '{{selector:h1 span|first|trim}}',
		creator: ['音乐人', '{{selector:#info a|first|trim}}'],
		cover: '{{selector:#mainpic img?src|first}}',
		intro: '{{selector:#link-report .intro|first|trim}}',
		extra: [{ name: '评分', value: '', type: 'number' }],
	},
	{
		id: 'xiaoyuzhou', name: '小宇宙单集', kind: 'music', sub: '音乐', folder, type: 'podcast', status: '想听',
		triggers: ['https://www.xiaoyuzhoufm.com/episode/'],
		title: '{{meta:property:og:title|trim}}',
		creator: ['主播', '{{selector:.podcast-title|first|trim}}'],
		cover: '{{meta:property:og:image}}',
		intro: '{{meta:property:og:description|trim}}',
		extra: [{ name: '评分', value: '', type: 'number' }],
	},
];

export function clipperTemplates(mediaFolder: string): ClipperTemplate[] {
	// 没填文件夹时按当前语言取默认书影音文件夹（中文「书影音」、英文「Media」），和设置页默认值同一处
	const root = mediaFolder.trim().replace(/^\/+|\/+$/g, '') || storageDefaults(getLang()).mediaFolder;
	return SOURCES(root).map((s) => ({
		schemaVersion: '0.1.0',
		name: `LexDays · ${t(s.name)}`,
		behavior: 'create',
		noteNameFormat: '{{title|safe_name}}',
		path: `${root}/${s.sub}`,
		triggers: s.triggers,
		properties: [
			{ name: 'type', value: s.type, type: 'text' },
			{ name: 'title', value: s.title, type: 'text' },
			{ name: s.creator[0], value: s.creator[1], type: 'text' },
			{ name: '封面', value: s.cover, type: 'text' },
			{ name: '状态', value: s.status, type: 'text' },
			...s.extra,
			{ name: '开始日期', value: '', type: 'date' },
			{ name: '完成日期', value: '', type: 'date' },
			{ name: '短评', value: '', type: 'text' },
			{ name: '简介', value: s.intro, type: 'text' },
			{ name: 'url', value: '{{url}}', type: 'text' },
			{ name: 'created', value: '{{date}}', type: 'date' },
		],
		noteContentFormat: body(s),
	}));
}

/** 每个模板一个文件，可在 Web Clipper 设置里逐个导入 */
export function clipperFiles(mediaFolder: string): { name: string; json: string }[] {
	return clipperTemplates(mediaFolder).map((tpl, i) => ({
		name: `lexdays-clipper-${SOURCES('')[i]!.id}.json`,
		json: JSON.stringify(tpl, null, 2),
	}));
}
