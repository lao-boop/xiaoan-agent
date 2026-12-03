// Resolve the original speaker from event metadata, never from the relay instruction.
export function relaySenderName(id, displayName, ownerId) {
  const account = String(id ?? '').trim();
  const name = String(displayName ?? '').replace(/[\r\n]+/g, ' ').trim();
  if (name && name !== account) return name;
  if (account && account === String(ownerId ?? '')) return '老板';
  return account || '来源未记录';
}

export function attributedRelay(senderName, text) {
  return text ? `【传话】${senderName}：${text}` : '';
}
