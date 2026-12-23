import { t } from '../../i18n';
export interface DownloadFile { name: string; bytes: number; sha256: string }
export interface DownloadItem { id: string; name: string; description: string; license: string; url: string; files: readonly DownloadFile[] }
export const DOWNLOAD_RELEASE = 'https://github.com/Lynn-x/LexDays/releases/download/downloads-v1';
export const DOWNLOADS: readonly DownloadItem[] = [{
	id: 'cutout-u2netp-fp16', get name() { return t('本地抠图模型'); }, get description() { return t('把照片里的主体抠出来做成贴纸。约 {size} MB，从 GitHub 下载。照片只在本机处理，不会上传。'); }, license: 'Apache-2.0', url: DOWNLOAD_RELEASE,
	files: [
		{ name: 'model.json', bytes: 402346, sha256: 'a55709042f98b33b42c9c6d73cf158570452116192e0ddbff64862a8baa1cadc' },
		{ name: 'weights.bin', bytes: 2252582, sha256: '865280b6a02e529735eef673c97e00d573e0399ee17a4a9cb760f9ee1c92c21f' },
		{ name: 'LICENSE-u2netp.txt', bytes: 11931, sha256: '25ebe6ac0326f94bb64de966c3342a24a252636b69f35cc7e3eb61078c1e2daf' },
	],
}, {
	id: 'font-lexdays-kai', get name() { return t('贴纸手写字体'); }, get description() { return t('边缘文字使用手写楷体。约 {size} MB，从 GitHub 下载。'); }, license: 'SIL OFL 1.1', url: DOWNLOAD_RELEASE,
	files: [
		{ name: 'lexdays-kai.woff2', bytes: 1861424, sha256: '64422bc0fc55de8dd97e50db585d469e346725262aee6f5b51f4825a43f4d128' },
		{ name: 'OFL-lxgw-wenkai.txt', bytes: 5482, sha256: 'ef55a4a48de989df127ecae8ac520e957b41ac0d8a0a1c912068a848160b801c' },
	],
}];
