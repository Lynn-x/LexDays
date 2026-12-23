// 生产包按实际字节限制。毫秒计时单独报告，避免把机器忙闲当成发布条件。
export function checkSize(js, css) {
	for (const [name, bytes, max] of [['main.js', js, 1_300_000], ['styles.css', css, 1_450_000]]) {
		if (bytes > max) throw new Error(`${name} is ${bytes} bytes (limit ${max})`);
	}
}
