// Injected into every page the agent opens (Playwright MCP --init-script).
// Playwright drives a real mouse but draws nothing; this paints a visible cursor that glides to each
// mouse position and pulses on click, so people on the call can follow what the agent is doing.
(() => {
	if (window.__metamateCursor) return;
	window.__metamateCursor = true;

	const install = () => {
		const style = document.createElement('style');
		style.textContent = `
			#mm-cursor { position: fixed; left: 0; top: 0; width: 26px; height: 26px; z-index: 2147483647;
				pointer-events: none; transform: translate(-40px, -40px); transition: transform 450ms cubic-bezier(.3,.7,.3,1);
				filter: drop-shadow(0 2px 3px rgba(0,0,0,.35)); }
			#mm-ring { position: fixed; left: 0; top: 0; width: 34px; height: 34px; margin: -17px 0 0 -17px; z-index: 2147483646;
				pointer-events: none; border-radius: 50%; border: 3px solid #7c5cff; opacity: 0; }
			#mm-ring.pulse { animation: mm-pulse 500ms ease-out; }
			@keyframes mm-pulse { from { opacity: .9; transform: scale(.4); } to { opacity: 0; transform: scale(1.6); } }`;
		const cursor = document.createElement('div');
		cursor.id = 'mm-cursor';
		cursor.innerHTML = '<svg viewBox="0 0 24 24" width="26" height="26"><path d="M4 2l16 9.5-7 1.6-3.6 6.9z" fill="#7c5cff" stroke="white" stroke-width="1.6" stroke-linejoin="round"/></svg>';
		const ring = document.createElement('div');
		ring.id = 'mm-ring';
		document.head.append(style);
		document.body.append(cursor, ring);

		const last = JSON.parse(sessionStorage.getItem('mm-cursor') || 'null');
		if (last) cursor.style.transform = `translate(${last.x}px, ${last.y}px)`;

		addEventListener('mousemove', (e) => {
			cursor.style.transform = `translate(${e.clientX}px, ${e.clientY}px)`;
			sessionStorage.setItem('mm-cursor', JSON.stringify({ x: e.clientX, y: e.clientY }));
		}, true);
		addEventListener('mousedown', (e) => {
			ring.style.left = `${e.clientX}px`;
			ring.style.top = `${e.clientY}px`;
			ring.classList.remove('pulse');
			void ring.offsetWidth; // restart the animation
			ring.classList.add('pulse');
		}, true);
	};

	// Init scripts run before the document is parsed; wait for <body> so the overlay isn't dropped.
	if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install);
	else install();
})();
