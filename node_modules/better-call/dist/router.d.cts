import { Endpoint } from "./endpoint.cjs";
import { MiddlewareHandler } from "./middleware.cjs";
interface RouterConfig {
  /**
   * When true, rethrows unhandled errors from `onRequest`, middleware,
   * endpoints, and `onResponse` instead of converting them into a `Response`.
   *
   * @default false
   */
  throwError?: boolean;
  basePath?: string;
  routerMiddleware?: Array<{
    path: string;
    middleware: MiddlewareHandler;
  }>;
  /**
   * additional Context that needs to passed to endpoints
   *
   * this will be available on `ctx.context` on endpoints
   */
  routerContext?: Record<string, any>;
  /**
   * A callback to run before returning a response.
   *
   * Runs for endpoint responses and for error responses produced from
   * `onRequest`, middleware, or endpoints. Skipped when `onRequest` returns
   * a `Response` directly. If `onResponse` throws, the error goes through
   * `onError` and default error handling without invoking `onResponse` again.
   */
  onResponse?: (response: Response, request: Request) => any | Promise<any>;
  /**
   * A callback to run before routing a request.
   *
   * Returning a `Response` returns it immediately and skips routing and
   * `onResponse`. Returning a `Request` replaces the request passed
   * downstream. Throwing sends the error through `onError` and default error
   * handling, and the resulting error response passes through `onResponse`.
   */
  onRequest?: (request: Request) => any | Promise<any>;
  /**
   * A callback to run when an error is thrown in `onRequest`, middleware,
   * an endpoint, or `onResponse`.
   *
   * Returning a `Response` uses it as the HTTP response. Throwing an
   * `APIError` converts it to a `Response`; throwing any other error rejects
   * the handler. Returning `void` falls back to `throwError`, `APIError`
   * serialization, or an empty `500` response.
   *
   * @param error - the error that was thrown in the router, hooks, or middleware.
   * @returns a Response object that will be returned to the client.
   */
  onError?: (error: unknown, request: Request) => void | Promise<void> | Response | Promise<Response>;
  /**
   * List of allowed media types (MIME types) for the router
   *
   * if provided, only the media types in the list will be allowed to be passed in the body.
   *
   * If an endpoint has allowed media types, it will override the router's allowed media types.
   *
   * @example
   * ```ts
   * const router = createRouter({
   * 		allowedMediaTypes: ["application/json", "application/x-www-form-urlencoded"],
   * 	})
   */
  allowedMediaTypes?: string[];
  /**
   * Skip trailing slashes
   *
   * @default false
   */
  skipTrailingSlashes?: boolean;
  /**
   * Open API route configuration
   */
  openapi?: {
    /**
     * Disable openapi route
     *
     * @default false
     */
    disabled?: boolean;
    /**
     * A path to display open api using scalar
     *
     * @default "/api/reference"
     */
    path?: string;
    /**
     * Scalar Configuration
     */
    scalar?: {
      /**
       * Title
       * @default "Open API Reference"
       */
      title?: string;
      /**
       * Description
       *
       * @default "Better Call Open API Reference"
       */
      description?: string;
      /**
       * Logo URL
       */
      logo?: string;
      /**
       * Scalar theme
       * @default "saturn"
       */
      theme?: string;
    };
  };
}
declare const createRouter: <E extends Record<string, Endpoint>, Config extends RouterConfig>(endpoints: E, config?: Config) => {
  handler: (request: Request) => Promise<Response>;
  endpoints: E;
};
type Router = ReturnType<typeof createRouter>;
export { Router, RouterConfig, createRouter };
//# sourceMappingURL=router.d.cts.map