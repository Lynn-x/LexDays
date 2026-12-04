import { mount, unmount } from 'svelte';
import TourOverlay from './TourOverlay.svelte';
import type { TourRendererFactory, TourRenderState } from './types';

interface TourOverlayExports {
	setState: (next: TourRenderState) => void;
}

export const mountTourRenderer: TourRendererFactory = (callbacks) => {
	let component: (Record<string, unknown> & TourOverlayExports) | null = null;
	let host: HTMLElement | null = null;
	let mountedDoc: Document | null = null;
	let destroyed = false;

	function teardown(): void {
		const prevComponent = component;
		const prevHost = host;
		component = null;
		host = null;
		mountedDoc = null;
		if (prevComponent) void unmount(prevComponent);
		prevHost?.remove();
	}

	return {
		render(state: TourRenderState): void {
			if (destroyed) return;
			if (state.phase === 'idle') {
				teardown();
				return;
			}
			const doc = state.targetDoc;
			if (!doc?.body || typeof doc.body.appendChild !== 'function' || !('createElement' in doc)) {
				teardown();
				return;
			}
			if (component && mountedDoc === doc && host?.isConnected) {
				component.setState(state);
				return;
			}
			teardown();
			const container = doc.createElement('div');
			container.className = 'lp-tour-mount';
			doc.body.appendChild(container);
			host = container;
			mountedDoc = doc;
			component = mount(TourOverlay, {
				target: container,
				props: { initialState: state, callbacks },
			}) as Record<string, unknown> & TourOverlayExports;
		},
		destroy(): void {
			destroyed = true;
			teardown();
		},
	};
};
