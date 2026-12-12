const encoding = new TextEncoder();
const decoding = new TextDecoder();
const toHex = bytes => Uint8Array.from(bytes).reduce((hex, byte) => hex + byte.toString(16).padStart(2, "0"), "");
const fromHex = hex => Uint8Array.from(hex.match(/../g), byte => parseInt(byte, 16));
const aad = worldId => encoding.encode(`cyberpunk-ffg-armory/tap-nodes/v1/${worldId}`);

function webCrypto() {
  if (!globalThis.crypto?.subtle) throw Error("Хранилищу карт TAP нужен защищённый адрес Foundry: HTTPS или localhost.");
  return globalThis.crypto;
}

export function newTapMapKey() {
  return toHex(webCrypto().getRandomValues(new Uint8Array(32)));
}

export function importTapMapKey(value) {
  const key = String(value).trim();
  if (!/^[\da-f]{64}$/i.test(key)) throw Error("Ключ карты должен содержать 64 шестнадцатеричных символа.");
  return webCrypto().subtle.importKey("raw", fromHex(key), "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function sealTapWorld(key, worldId, record) {
  const crypto = webCrypto();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad(worldId) },
    key, encoding.encode(JSON.stringify({ record })));
  return { version: 1, iv: toHex(iv), data: toHex(new Uint8Array(data)) };
}

export async function openTapWorld(key, worldId, envelope) {
  try {
    if (envelope.version !== 1 || !/^[\da-f]{24}$/.test(envelope.iv)
      || !/^(?:[\da-f]{2}){16,}$/.test(envelope.data)) throw Error();
    const data = await webCrypto().subtle.decrypt({ name: "AES-GCM", iv: fromHex(envelope.iv),
      additionalData: aad(worldId) }, key, fromHex(envelope.data));
    const { record } = JSON.parse(decoding.decode(data));
    return record ?? null;
  } catch {
    throw Error("Ключ не открывает хранилище карт TAP этого мира.");
  }
}
