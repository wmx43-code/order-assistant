export const CANVA_VERIFICATION_HINT = '请在专用浏览器的 Canva 页面手动完成人机验证，再回到工作台重试。';

export function canvaVerificationError() {
  return Object.assign(new Error(CANVA_VERIFICATION_HINT), {code:'CANVA_VERIFICATION_REQUIRED'});
}

// CDP and some older order helpers only preserve the message or wrap the cause.
export function isCanvaVerificationError(error) {
  for (let depth=0; error && depth<10; depth++,error=error.cause) {
    if (error.code === 'CANVA_VERIFICATION_REQUIRED' ||
        String(error.message ?? error).includes(CANVA_VERIFICATION_HINT)) return true;
  }
  return false;
}

export function rethrowCanvaVerification(error) {
  if (isCanvaVerificationError(error)) {
    if (error.code === 'CANVA_VERIFICATION_REQUIRED' && error.message === CANVA_VERIFICATION_HINT) throw error;
    throw canvaVerificationError();
  }
}

// Also serialized into the tab probe. Keep this function independent of module scope.
export function isCanvaVerificationPage({ url, title = '', text = '' } = {}) {
  let page;
  try { page = new URL(url); } catch { return false; }
  if (!['https://www.canva.com', 'https://canva.com'].includes(page.origin) || page.username || page.password) return false;
  const heading = String(title).trim();
  if (/^(?:请稍候|请稍等|請稍候|請稍等|just a moment)[.。…\s]*$/i.test(heading)) return true;
  // An ordinary help article can describe the challenge. Look for the actual
  // prompt, not just a URL containing "cloudflare" or a passing mention.
  return /^(?:请验证[您你]是真人|請驗證[您你]是真人|(?:please )?verify (?:that )?you(?: are|'re) human)[。.!！\s]*$/im
    .test(String(text).slice(0, 1600).trim());
}

// Restricted to the top document. Do not enter the challenge frame, click a
// control or send page text back to the app.
function verificationInPage(check, readText = true) {
  if (!['https://www.canva.com', 'https://canva.com'].includes(location.origin)) return false;
  const page = {url:location.href, title:document.title};
  if (check(page)) return true;
  const widget = document.querySelector('iframe[src^="https://challenges.cloudflare.com/"], #challenge-running, .cf-turnstile');
  if (widget?.getClientRects?.().length) return true;
  return readText && check({...page, text:document.body?.innerText?.slice(0, 1600)});
}

const expression = '(' + verificationInPage.toString() + ')(' + isCanvaVerificationPage.toString();
export const CANVA_VERIFICATION_EXPRESSION = expression + ')';
export const CANVA_VERIFICATION_QUICK_EXPRESSION = expression + ',false)';
