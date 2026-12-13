// 命令式弹窗（Modal / Setting）挂载 DatePicker.svelte 的统一辅助：关闭弹窗时一次性卸载防泄漏。
import { mount, unmount } from 'svelte';
import { todayYmd } from '../domain/dates';
import { t } from '../i18n';
import DatePicker from './DatePicker.svelte';

export interface DateFieldOptions {
	value: string;
	firstDay: 0 | 1;
	label: string;
	clearable?: boolean;
	initialOpen?: boolean;
	placeholder?: string;
	today?: string;
	onChange: (date: string) => void;
}

interface MountedDatePicker {
	setValue?: (next: string) => void;
	focus?: () => void;
}

export class DateFieldGroup {
	private mounted: Record<string, unknown>[] = [];

	mount(target: HTMLElement, opts: DateFieldOptions): { focus: () => void } {
		const inst = mount(DatePicker, {
			target,
			props: {
				value: opts.value,
				today: opts.today ?? todayYmd(),
				firstDay: opts.firstDay,
				label: opts.label,
				placeholder: opts.placeholder ?? t('选择日期'),
				variant: 'lp-dp-field',
				showIcon: true,
				clearable: opts.clearable ?? false,
				fixed: true,
				initialOpen: opts.initialOpen,
				onPick: (date: string) => {
					inst.setValue?.(date);
					opts.onChange(date);
				},
			},
		}) as Record<string, unknown> & MountedDatePicker;
		this.mounted.push(inst);
		return { focus: () => inst.focus?.() };
	}

	destroy(): void {
		for (const inst of this.mounted.splice(0)) {
			void unmount(inst);
		}
	}
}
