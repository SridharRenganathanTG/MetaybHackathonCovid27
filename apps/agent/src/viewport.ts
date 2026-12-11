// Size of the agent's browser window, which is also the size of the video the prospect sees.
// 16:9 by default so it fills a laptop or projector screen. Override with BROWSER_VIEWPORT=1280,800.
const [w, h] = (process.env.BROWSER_VIEWPORT ?? '1440,810').split(',').map(Number);

export const VIEWPORT = { width: w || 1440, height: h || 810 };
