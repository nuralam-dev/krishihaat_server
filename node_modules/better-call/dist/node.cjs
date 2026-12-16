Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
const require_request = require("./adapters/node/request.cjs");
// src/adapters/node/index.ts
const getProtocol = (req) => {
	const raw = req.headers["x-forwarded-proto"];
	const forwarded = (Array.isArray(raw) ? raw[0] : raw)?.split(",")[0]?.trim().toLowerCase();
	if (forwarded === "http" || forwarded === "https") return forwarded;
	return req.socket?.encrypted ? "https" : "http";
};
function toNodeHandler(handler) {
	return async (req, res, next) => {
		let request;
		try {
			const base = `${getProtocol(req)}://${req.headers[":authority"] || req.headers.host}`;
			request = require_request.getRequest({
				base,
				request: req
			});
		} catch {
			res.writeHead(400).end();
			return;
		}
		try {
			const response = await handler(request);
			return await require_request.setResponse(res, response);
		} catch (error) {
			if (typeof next === "function") {
				next(error);
				return;
			}
			console.error(`# SERVER_ERROR: `, error);
			if (res.headersSent) res.destroy();
			else res.writeHead(500).end();
		}
	};
}
exports.getRequest = require_request.getRequest;
exports.setResponse = require_request.setResponse;
exports.toNodeHandler = toNodeHandler;

//# sourceMappingURL=node.cjs.map