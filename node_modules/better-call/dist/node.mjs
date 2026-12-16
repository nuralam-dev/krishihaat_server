import { getRequest, setResponse } from "./adapters/node/request.mjs";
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
			request = getRequest({
				base,
				request: req
			});
		} catch {
			res.writeHead(400).end();
			return;
		}
		try {
			const response = await handler(request);
			return await setResponse(res, response);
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
export { getRequest, setResponse, toNodeHandler };

//# sourceMappingURL=node.mjs.map