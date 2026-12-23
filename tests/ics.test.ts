import { describe, expect, it } from 'vitest';
import {
	escapeText, foldLine, icsContentHash, isLexDaysUid, lexDaysEvents, lexDaysUid, parseContentLine, parseIcsEvents,
	repeatToRrule, serializeScheduleToIcs, unescapeText, unfoldIcs, type LexDaysIcsEvent,
} from '../src/domain/ics';
import { occurrences, parseRecurringSchedules } from '../src/domain/recurringSchedule';
import type { Schedule } from '../src/domain/schedule';

const SH = { timeZone: 'Asia/Shanghai' };
const cal = (...events: string[]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//EN', ...events, 'END:VCALENDAR'].join('\r\n');
const vevent = (...lines: string[]) => ['BEGIN:VEVENT', ...lines, 'END:VEVENT'].join('\r\n');
const WIN = { from: '2026-01-01', to: '2026-12-31' };
const utf8 = (s: string) => new TextEncoder().encode(s).length;

describe('折行与转义', () => {
	it('CRLF / LF 加空格或 Tab 的续行都能展开', () => {
		expect(unfoldIcs('SUMMARY:Hel\r\n lo\nDESCRIPTION:a\n\tb\r\n')).toEqual(['SUMMARY:Hello', 'DESCRIPTION:ab']);
	});

	it('参数里带引号的冒号不截断属性值', () => {
		expect(parseContentLine('DTSTART;TZID="America/New_York";X-A=1,2:20260101T090000')).toEqual({
			name: 'DTSTART', params: { TZID: 'America/New_York', 'X-A': '1,2' }, value: '20260101T090000',
		});
		expect(parseContentLine('ATTENDEE;CN="Doe: John":mailto:j@x.test')?.value).toBe('mailto:j@x.test');
	});

	it('转义字符双向一致', () => {
		const text = '会议, 第一场; 路径 共享\\备份\n第二行';
		expect(escapeText(text)).toBe('会议\\, 第一场\\; 路径 共享\\\\备份\\n第二行');
		expect(unescapeText(escapeText(text))).toBe(text);
		expect(unescapeText('a\\Nb')).toBe('a\nb');
	});

	it('按 UTF-8 字节折到 75 字节以内，不拆开汉字', () => {
		const line = `SUMMARY:${'中文标题'.repeat(20)}`;
		const folded = foldLine(line);
		for (const part of folded.split('\r\n')) expect(utf8(part)).toBeLessThanOrEqual(75);
		expect(unfoldIcs(folded)).toEqual([line]);
	});
});

describe('解析事件', () => {
	it('全天事件：DTEND 是不含的那天，转成闭区间', () => {
		const ics = cal(
			vevent('UID:a', 'SUMMARY:出差', 'DTSTART;VALUE=DATE:20261201', 'DTEND;VALUE=DATE:20261204'),
			vevent('UID:b', 'SUMMARY:生日', 'DTSTART;VALUE=DATE:20261210', 'DTEND;VALUE=DATE:20261211'),
			vevent('UID:c', 'SUMMARY:无结束', 'DTSTART;VALUE=DATE:20261212'),
		);
		expect(parseIcsEvents(ics, WIN, SH)).toEqual([
			{ uid: 'a', title: '出差', date: '2026-12-01', endDate: '2026-12-03', allDay: true },
			{ uid: 'b', title: '生日', date: '2026-12-10', allDay: true },
			{ uid: 'c', title: '无结束', date: '2026-12-12', allDay: true },
		]);
	});

	it('UTC、TZID、浮动时间换算到本地钟点', () => {
		const ics = cal(
			vevent('UID:utc', 'SUMMARY:UTC', 'DTSTART:20261201T020000Z', 'DTEND:20261201T030000Z'),
			vevent('UID:ny', 'SUMMARY:NY', 'DTSTART;TZID=America/New_York:20261201T090000', 'DURATION:PT90M'),
			vevent('UID:tk', 'SUMMARY:Tokyo', 'DTSTART;TZID=Asia/Tokyo:20261202T100000', 'DTEND;TZID=Asia/Tokyo:20261202T110000'),
			vevent('UID:fl', 'SUMMARY:浮动', 'DTSTART:20261203T080000', 'DTEND:20261203T083000'),
			vevent('UID:win', 'SUMMARY:Windows 时区名', 'DTSTART;TZID=China Standard Time:20261204T080000', 'DTEND;TZID=China Standard Time:20261204T090000'),
		);
		const got = parseIcsEvents(ics, WIN, SH).map((e) => [e.uid, e.date, e.start, e.end]);
		expect(got).toEqual([
			['utc', '2026-12-01', '10:00', '11:00'],
			['ny', '2026-12-01', '22:00', '23:30'],
			['tk', '2026-12-02', '09:00', '10:00'],
			['fl', '2026-12-03', '08:00', '08:30'],
			['win', '2026-12-04', '08:00', '09:00'],
		]);
	});

	it('跨天的带时刻事件带 endDate；正好到午夜的记成当天 23:59', () => {
		const ics = cal(
			vevent('UID:x', 'SUMMARY:夜车', 'DTSTART;TZID=Asia/Shanghai:20261201T220000', 'DTEND;TZID=Asia/Shanghai:20261202T060000'),
			vevent('UID:y', 'SUMMARY:到午夜', 'DTSTART;TZID=Asia/Shanghai:20261205T230000', 'DTEND;TZID=Asia/Shanghai:20261206T000000'),
		);
		const [a, b] = parseIcsEvents(ics, WIN, SH);
		expect(a).toMatchObject({ date: '2026-12-01', start: '22:00', end: '06:00', endDate: '2026-12-02', allDay: false });
		expect(b).toMatchObject({ date: '2026-12-05', start: '23:00', end: '23:59' });
		expect(b!.endDate).toBeUndefined();
	});

	it('取消的事件不显示；地点和备注带上', () => {
		const ics = cal(
			vevent('UID:c', 'SUMMARY:取消了', 'STATUS:CANCELLED', 'DTSTART:20261201T020000Z'),
			vevent('UID:k', 'SUMMARY:保留', 'STATUS:CONFIRMED', 'LOCATION:会议室\\, 3 楼', 'DESCRIPTION:第一行\\n第二行', 'DTSTART:20261201T020000Z'),
		);
		expect(parseIcsEvents(ics, WIN, SH)).toEqual([{
			uid: 'k', title: '保留', date: '2026-12-01', start: '10:00', allDay: false, location: '会议室, 3 楼', description: '第一行\n第二行',
		}]);
	});

	it('窗口外的不给', () => {
		const ics = cal(vevent('UID:a', 'SUMMARY:x', 'DTSTART;VALUE=DATE:20250101'));
		expect(parseIcsEvents(ics, WIN, SH)).toEqual([]);
	});
});

describe('重复事件展开', () => {
	const dates = (ics: string, range = WIN) => parseIcsEvents(ics, range, SH).map((e) => e.date);

	it('WEEKLY + BYDAY + COUNT，EXDATE 在 COUNT 之后排除', () => {
		const ics = cal(vevent('UID:w', 'SUMMARY:组会', 'DTSTART;TZID=Asia/Shanghai:20261102T100000', 'DTEND;TZID=Asia/Shanghai:20261102T110000',
			'RRULE:FREQ=WEEKLY;BYDAY=MO,WE;COUNT=4', 'EXDATE;TZID=Asia/Shanghai:20261104T100000'));
		expect(dates(ics)).toEqual(['2026-11-02', '2026-11-09', '2026-11-11']);
	});

	it('DAILY + INTERVAL + UNTIL', () => {
		const ics = cal(vevent('UID:d', 'SUMMARY:跑步', 'DTSTART:20261201T000000Z', 'RRULE:FREQ=DAILY;INTERVAL=2;UNTIL=20261207T000000Z'));
		expect(dates(ics)).toEqual(['2026-12-01', '2026-12-03', '2026-12-05', '2026-12-07']);
	});

	it('MONTHLY：每月最后一个周五；31 号的月份跳过短月', () => {
		const lastFri = cal(vevent('UID:f', 'SUMMARY:复盘', 'DTSTART;VALUE=DATE:20260130', 'RRULE:FREQ=MONTHLY;BYDAY=-1FR;COUNT=3'));
		expect(dates(lastFri)).toEqual(['2026-01-30', '2026-02-27', '2026-03-27']);
		const d31 = cal(vevent('UID:m', 'SUMMARY:月底', 'DTSTART;VALUE=DATE:20260131', 'RRULE:FREQ=MONTHLY;COUNT=4'));
		expect(dates(d31)).toEqual(['2026-01-31', '2026-03-31', '2026-05-31', '2026-07-31']);
	});

	it('YEARLY，只给窗口内的那几次', () => {
		const ics = cal(vevent('UID:y', 'SUMMARY:纪念日', 'DTSTART;VALUE=DATE:20200315', 'RRULE:FREQ=YEARLY'));
		expect(dates(ics)).toEqual(['2026-03-15']);
	});

	it('很早开始的每日事件只展开窗口内的', () => {
		const ics = cal(vevent('UID:d', 'SUMMARY:打卡', 'DTSTART;VALUE=DATE:20100101', 'RRULE:FREQ=DAILY'));
		expect(dates(ics, { from: '2026-12-01', to: '2026-12-03' })).toEqual(['2026-12-01', '2026-12-02', '2026-12-03']);
	});

	it('RECURRENCE-ID 改期的那次替换原来那次；取消的那次不显示', () => {
		const ics = cal(
			vevent('UID:r', 'SUMMARY:周会', 'DTSTART;TZID=Asia/Shanghai:20261207T090000', 'DTEND;TZID=Asia/Shanghai:20261207T100000', 'RRULE:FREQ=WEEKLY;COUNT=3'),
			vevent('UID:r', 'SUMMARY:周会（改期）', 'RECURRENCE-ID;TZID=Asia/Shanghai:20261214T090000', 'DTSTART;TZID=Asia/Shanghai:20261215T140000', 'DTEND;TZID=Asia/Shanghai:20261215T150000'),
			vevent('UID:r', 'SUMMARY:周会', 'RECURRENCE-ID;TZID=Asia/Shanghai:20261221T090000', 'STATUS:CANCELLED', 'DTSTART;TZID=Asia/Shanghai:20261221T090000'),
		);
		expect(parseIcsEvents(ics, WIN, SH).map((e) => [e.date, e.start, e.title])).toEqual([
			['2026-12-07', '09:00', '周会'], ['2026-12-15', '14:00', '周会（改期）'],
		]);
	});

	it('源时区的夏令时切换按钟面走（纽约 9 点 → 上海 22 点 / 21 点）', () => {
		const ics = cal(vevent('UID:dst', 'SUMMARY:NY', 'DTSTART;TZID=America/New_York:20260302T090000', 'RRULE:FREQ=WEEKLY;COUNT=2'));
		expect(parseIcsEvents(ics, WIN, SH).map((e) => `${e.date} ${e.start}`)).toEqual(['2026-03-02 22:00', '2026-03-09 21:00']);
	});
});

describe('序列化', () => {
	const now = new Date('2026-12-01T00:00:00Z');
	const opts = { now, timeZone: 'Asia/Shanghai' };
	const one: LexDaysIcsEvent = { identity: 'v|once|日记/2026-12-02.md|2026-12-02|评审 [[项目A|A 项目]]', title: '评审 [[项目A|A 项目]]', date: '2026-12-02', start: '09:30', end: '11:00' };

	it('CRLF 换行、每行不超过 75 字节、UID 是 lexdays-<hash>@lexdays.local', () => {
		const ics = serializeScheduleToIcs([{ ...one, title: '很长的标题'.repeat(12) }], opts);
		expect(ics.endsWith('\r\n')).toBe(true);
		expect(ics.replace(/\r\n/g, '')).not.toMatch(/\n/);
		for (const line of ics.split('\r\n')) expect(utf8(line)).toBeLessThanOrEqual(75);
		const uid = /UID:(.+)/.exec(ics)![1]!.trim();
		expect(isLexDaysUid(uid)).toBe(true);
		expect(uid).toBe(lexDaysUid(one.identity));
	});

	it('单次日程往返一致，链接只留显示文字', () => {
		const back = parseIcsEvents(serializeScheduleToIcs([one], opts), WIN, SH);
		expect(back).toEqual([{ uid: lexDaysUid(one.identity), title: '评审 A 项目', date: '2026-12-02', start: '09:30', end: '11:00', allDay: false }]);
	});

	it('CalDAV 年度日程从 Markdown 转成 YEARLY，读回时保留闰日、跳过日期和结束日', () => {
		const rows = parseRecurringSchedules([
			'- 09:00 - 10:00 年检 🔁 every year 📅 2026-07-01',
			'- 18:00 - 19:00 生日 🔁 every year until 2028-02-29 📅 2024-02-29',
			'\t- ❌ 2026-02-28',
		].join('\n'), 'r.md');
		const events = lexDaysEvents([], rows, 'vault', opts.timeZone);
		const ics = serializeScheduleToIcs(events, opts);
		expect(unfoldIcs(ics).filter((line) => line.startsWith('RRULE:'))).toEqual([
			'RRULE:FREQ=YEARLY',
			'RRULE:FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=28,29;BYSETPOS=-1;UNTIL=20280229T155959Z',
		]);
		const back = parseIcsEvents(ics, { from: '2024-01-01', to: '2029-12-31' }, SH);
		const dates = (title: string) => back.filter((e) => e.title === title).map((e) => e.date);
		expect(dates('年检')).toEqual(['2026-07-01', '2027-07-01', '2028-07-01', '2029-07-01']);
		expect(dates('生日')).toEqual(['2024-02-29', '2025-02-28', '2027-02-28', '2028-02-29']);
	});

	it('跨天日程往返一致；没写结束按 1 小时', () => {
		const multi: LexDaysIcsEvent = { identity: 'm', title: '出差', date: '2026-12-03', start: '08:00', end: '18:00', endDate: '2026-12-05' };
		const open: LexDaysIcsEvent = { identity: 'o', title: '电话', date: '2026-12-06', start: '23:30' };
		const back = parseIcsEvents(serializeScheduleToIcs([multi, open], opts), WIN, SH);
		expect(back.map((e) => [e.date, e.start, e.end, e.endDate])).toEqual([
			['2026-12-03', '08:00', '18:00', '2026-12-05'],
			['2026-12-06', '23:30', '00:30', '2026-12-07'],
		]);
	});

	it('重复日程（含跳过的那次和截止日）往返后和 LexDays 自己算的日期一样', () => {
		for (const [rule, anchor] of [['every 2 weeks until 2027-03-01', '2026-12-02'], ['every month', '2026-01-31'],
			['every weekday', '2026-12-04'], ['every year', '2024-02-29'], ['every 3 days', '2026-12-01']] as const) {
			const rrule = repeatToRrule(rule, anchor, 'Asia/Shanghai')!;
			const skips = [occurrences(rule, anchor, anchor, '2030-12-31', new Set()).next().value!];
			const ev: LexDaysIcsEvent = { identity: rule, title: '例会', date: anchor, start: '10:00', end: '11:00', rrule, exdates: skips };
			const range = { from: '2024-01-01', to: '2028-12-31' };
			const back = parseIcsEvents(serializeScheduleToIcs([ev], opts), range, SH).map((e) => e.date);
			const expected = [...occurrences(rule, anchor, range.from, range.to, new Set(skips))];
			expect(back, rule).toEqual(expected);
		}
	});

	it('内容指纹不受 DTSTAMP 影响，内容一变就变', () => {
		const a = serializeScheduleToIcs([one], opts);
		const b = serializeScheduleToIcs([one], { ...opts, now: new Date('2027-01-01T00:00:00Z') });
		const c = serializeScheduleToIcs([{ ...one, end: '12:00' }], opts);
		expect(icsContentHash(a)).toBe(icsContentHash(b));
		expect(icsContentHash(a)).not.toBe(icsContentHash(c));
	});

	it('日程 → 推送清单：身份稳定，同名同日的加序号不撞 UID', () => {
		const s = (over: Partial<Schedule>): Schedule => ({ path: 'd/2026-12-02.md', date: '2026-12-02', start: '09:00', title: '会', links: [], line: 3, raw: '', ...over });
		const list = lexDaysEvents([s({}), s({ start: '15:00', line: 4 }), s({ series: { path: 'r.md', line: 1, date: '2026-12-02', anchor: '2026-12-01', rule: 'every day' } })],
			[{ schedule: s({ path: 'r.md', date: '2026-12-01' }), rule: 'every week', skips: new Set(['2026-12-08']) }], 'vault');
		expect(list).toHaveLength(3);
		expect(new Set(list.map((e) => lexDaysUid(e.identity))).size).toBe(3);
		expect(list[2]).toMatchObject({ rrule: 'FREQ=WEEKLY', exdates: ['2026-12-08'] });
		const again = lexDaysEvents([s({}), s({ start: '15:00', line: 4 })], [], 'vault');
		expect(again.map((e) => e.identity)).toEqual(list.slice(0, 2).map((e) => e.identity));
	});
});

describe('企业微信风格的 .ics', () => {
	const wrap = (body: string) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${body}\r\nEND:VCALENDAR\r\n`;
	it('TZID="China Standard Time"（带引号）、CST、GMT+8、小写属性名、没有 DTEND 都按北京时间换算', () => {
		const text = wrap([
			'BEGIN:VEVENT', 'UID:w1', 'DTSTART;TZID="China Standard Time":20261215T090000', 'DTEND;TZID="China Standard Time":20261215T100000', 'SUMMARY:周会', 'END:VEVENT',
			'BEGIN:VEVENT', 'UID:w2', 'DTSTART;TZID=CST:20261215T140000', 'SUMMARY:没有结束时间', 'END:VEVENT',
			'BEGIN:VEVENT', 'UID:w3', 'dtstart;tzid="(UTC+08:00) Beijing, Chongqing":20261216T080000', 'dtend;tzid="(UTC+08:00) Beijing, Chongqing":20261216T083000', 'summary:早会', 'END:VEVENT',
			'BEGIN:VEVENT', 'UID:w4', 'DTSTART;TZID=Asia/Shanghai:20261216T230000', 'DTEND;TZID=Asia/Shanghai:20261217T003000', 'SUMMARY:跨夜', 'END:VEVENT',
		].join('\r\n'));
		const range = { from: '2026-12-01', to: '2026-12-31' };
		const inShanghai = parseIcsEvents(text, range, { timeZone: 'Asia/Shanghai' });
		expect(inShanghai.map((e) => [e.title, e.date, e.start, e.end ?? null, e.endDate ?? null])).toEqual([
			['周会', '2026-12-15', '09:00', '10:00', null],
			['没有结束时间', '2026-12-15', '14:00', null, null],
			['早会', '2026-12-16', '08:00', '08:30', null],
			['跨夜', '2026-12-16', '23:00', '00:30', '2026-12-17'],
		]);
		// 换到东京看：都晚一小时，说明时区认出来了，不是当成浮动时间
		const inTokyo = parseIcsEvents(text, range, { timeZone: 'Asia/Tokyo' });
		expect(inTokyo.map((e) => e.start)).toEqual(['10:00', '15:00', '09:00', '00:00']);
	});
});
