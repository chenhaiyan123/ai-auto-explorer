import { WAKE_API } from './wakeClient';
import { getDeviceId } from './llmProvider';

export type ShareTarget = { projectId: string; username: string; email: string };

// Only the separately confirmed text is sent. Never accept a project, scan the workspace or queue retries.
export async function shareQuestion(target: ShareTarget, text: string): Promise<boolean> {
  const question = text.trim().replace(/\s+/g, ' ');
  if (!WAKE_API || !target.projectId || question.length < 4 || question.length > 300) return false;
  try {
    // A different tab may have switched accounts while the feedback dialog was open.
    const user = JSON.parse(localStorage.getItem('exploration_auth_session') || 'null');
    if (user?.username !== target.username || (user.email || '') !== target.email) return false;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (target.email) {
      const token = localStorage.getItem('aae-auth-token');
      if (!token) return false;
      headers.Authorization = `Bearer ${token}`;
    } else {
      const device = getDeviceId();
      if (!device || device === 'nodev') return false;
      headers['X-Device-Id'] = device;
    }
    const r = await fetch(`${WAKE_API}/questions/log`, {
      method: 'POST', headers, redirect: 'error', signal: AbortSignal.timeout(10000),
      body: JSON.stringify({ share: 'manual-v1', projectId: target.projectId, question }),
    });
    return r.ok && (await r.json()).ok === true;
  } catch { return false; }
}
