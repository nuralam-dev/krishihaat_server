import { Router } from "./router.cjs";
import { getRequest, setResponse } from "./adapters/node/request.cjs";
import { IncomingMessage, ServerResponse } from "node:http";
declare function toNodeHandler(handler: Router["handler"]): (req: IncomingMessage, res: ServerResponse, next?: (error?: unknown) => void) => Promise<void>;
export { getRequest, setResponse, toNodeHandler };
//# sourceMappingURL=node.d.cts.map