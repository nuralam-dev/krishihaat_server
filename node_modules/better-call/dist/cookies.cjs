Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
const require_crypto = require("./crypto.cjs");
const require_utils = require("./utils.cjs");
// src/cookies.ts
const COOKIE_PREFIXES = {
	secure: "__Secure-",
	host: "__Host-"
};
const getCookieKey = (key, prefix) => {
	if (!prefix) return key;
	if (prefix !== "secure" && prefix !== "host") return void 0;
	return COOKIE_PREFIXES[prefix] + key;
};
/**
* Cookie-name characters: an RFC 9110 token.
*
* @see https://datatracker.ietf.org/doc/html/rfc6265#section-4.1.1
* @see https://datatracker.ietf.org/doc/html/rfc9110#section-5.6.2
*/
const COOKIE_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
/** Control characters, which no cookie value may contain. */
const CONTROL_CHARACTER = /[\x00-\x1F\x7F]/;
/**
* Removes spaces and horizontal tabs only. `String.prototype.trim()` also
* removes characters such as NBSP and vertical tab, which would let a
* malformed name or value pass as a valid one.
*
* @see https://datatracker.ietf.org/doc/html/rfc9110#section-5.6.3
*/
function trimWhitespace(str) {
	let start = 0;
	let end = str.length;
	while (start < end && (str[start] === " " || str[start] === "	")) start++;
	while (end > start && (str[end - 1] === " " || str[end - 1] === "	")) end--;
	return str.slice(start, end);
}
/**
* Parse an HTTP Cookie header string and returning an object of all cookie
* name-value pairs.
*
* A pair whose name is not a token or whose value contains a control
* character is skipped. Surrounding double quotes are removed only when the
* value both starts and ends with one. When a name repeats, the first valid
* value wins, as in most server cookie parsers.
*
* @see https://datatracker.ietf.org/doc/html/rfc6265#section-4.2.1
* @see https://datatracker.ietf.org/doc/html/rfc6265#section-5.4
*
* @param str the string representing a `Cookie` header value
*/
function parseCookies(str) {
	if (typeof str !== "string") throw new TypeError("argument str must be a string");
	const cookies = /* @__PURE__ */ new Map();
	for (const pair of str.split(";")) {
		const eqIdx = pair.indexOf("=");
		if (eqIdx === -1) continue;
		const key = trimWhitespace(pair.slice(0, eqIdx));
		if (cookies.has(key) || !COOKIE_NAME.test(key)) continue;
		let val = trimWhitespace(pair.slice(eqIdx + 1));
		if (val.length >= 2 && val.startsWith("\"") && val.endsWith("\"")) val = val.slice(1, -1);
		if (CONTROL_CHARACTER.test(val)) continue;
		cookies.set(key, require_utils.tryDecode(val));
	}
	return cookies;
}
function resolveCookie(name, value, options = {}) {
	const resolvedName = getCookieKey(name, options.prefix) ?? name;
	const resolvedOptions = { ...options };
	const lowerName = resolvedName.toLowerCase();
	if (lowerName.startsWith("__host-")) {
		resolvedOptions.secure = true;
		resolvedOptions.path = "/";
		resolvedOptions.domain = void 0;
	} else if (lowerName.startsWith("__secure-")) resolvedOptions.secure = true;
	if (resolvedOptions.partitioned === true || resolvedOptions.sameSite?.toLowerCase() === "none") resolvedOptions.secure = true;
	return {
		name: resolvedName,
		value,
		options: resolvedOptions
	};
}
function serializeCookieValue({ name, value, options }) {
	let cookie = `${name}=${value}`;
	if (typeof options.maxAge === "number" && options.maxAge >= 0) {
		if (options.maxAge > 3456e4) throw new Error("Cookies Max-Age SHOULD NOT be greater than 400 days (34560000 seconds) in duration.");
		cookie += `; Max-Age=${Math.floor(options.maxAge)}`;
	}
	if (options.domain) cookie += `; Domain=${options.domain}`;
	if (options.path) cookie += `; Path=${options.path}`;
	if (options.expires) {
		if (options.expires.getTime() - Date.now() > 3456e7) throw new Error("Cookies Expires SHOULD NOT be greater than 400 days (34560000 seconds) in the future.");
		cookie += `; Expires=${options.expires.toUTCString()}`;
	}
	if (options.httpOnly) cookie += "; HttpOnly";
	if (options.secure) cookie += "; Secure";
	if (options.sameSite) cookie += `; SameSite=${options.sameSite.charAt(0).toUpperCase() + options.sameSite.slice(1)}`;
	if (options.partitioned) cookie += "; Partitioned";
	return cookie;
}
const serializeCookie = (key, value, opt) => {
	value = encodeURIComponent(value);
	return serializeCookieValue(resolveCookie(key, value, opt));
};
const serializeSignedCookie = async (key, value, secret, opt) => {
	value = await require_crypto.signCookieValue(value, secret);
	return serializeCookieValue(resolveCookie(key, value, opt));
};
/**
* Verifies a signed cookie value against one or more secrets, parsing the
* value and its signature once and stopping at the first secret that matches.
*
* @param signedValue the decoded cookie value, `value.signature`, as returned
* by `ctx.getCookie` or `parseCookies`.
* @param secrets the secrets to try, in order. Put the current secret first.
* @returns `null` when `signedValue` is not a well-formed signed value, `false`
* when no secret matches, otherwise the decoded `value` and the `secretIndex`
* of the first matching secret. When `secretIndex` is not the index of the
* current secret, callers should sign the cookie again with the current secret.
* @throws {TypeError} when `secrets` is an empty array.
*/
async function verifySignedCookieValue(signedValue, secrets) {
	return require_crypto.verifySignedValue(signedValue, typeof secrets === "string" ? [secrets] : secrets);
}
exports.getCookieKey = getCookieKey;
exports.parseCookies = parseCookies;
exports.serializeCookie = serializeCookie;
exports.serializeSignedCookie = serializeSignedCookie;
exports.verifySignedCookieValue = verifySignedCookieValue;

//# sourceMappingURL=cookies.cjs.map