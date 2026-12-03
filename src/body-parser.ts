import parser from 'co-body';
import type * as Koa from 'koa';
import type {BodyParserOptions, BodyType} from './body-parser.types';
import {getIsEnabledBodyAs, getMimeTypes, isTypes} from './body-parser.utils';

/**
 * Global declaration for the added properties to the 'ctx.request'
 */
declare module 'koa' {
  // eslint-disable-next-line @typescript-eslint/consistent-type-definitions
  interface Request {
    body?: unknown;
    rawBody?: string;
  }
}

declare module 'http' {
  // eslint-disable-next-line @typescript-eslint/consistent-type-definitions
  interface IncomingMessage {
    body?: unknown;
    rawBody?: string;
  }
}
/**
 * Middleware wrapper which delegate options to the core code
 */
export function bodyParserWrapper(opts: BodyParserOptions = {}) {
  const {
    patchNode = false,
    parsedMethods = ['POST', 'PUT', 'PATCH'],
    detectJSON,
    onError,
    enableTypes = ['json', 'form'],
    extendTypes = {} as NonNullable<BodyParserOptions['extendTypes']>,
    enableRawChecking = false,
    ...restOpts
  } = opts;
  const isEnabledBodyAs = getIsEnabledBodyAs(enableTypes);
  const mimeTypes = getMimeTypes(extendTypes);

  /**
   * Handler to parse the request coming data
   */
  async function parseBody(ctx: Koa.Context) {
    const shouldParseBodyAs = (type: BodyType) => {
      return Boolean(
        isEnabledBodyAs[type] &&
        isTypes(ctx.request.get('content-type'), mimeTypes[type]),
      );
    };

    const bodyType = (() => {
      if (detectJSON?.(ctx) || shouldParseBodyAs('json')) return 'json';
      if (shouldParseBodyAs('form')) return 'form';
      if (shouldParseBodyAs('text') || shouldParseBodyAs('xml')) return 'text';
      return null;
    })();

    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
    if (!bodyType) return {} as Record<string, string>;
    const parserOptions = {
      // force co-body return raw body
      returnRawBody: true,
      strict: bodyType === 'json' ? restOpts.jsonStrict : undefined,
      [`${bodyType}Types`]: mimeTypes[bodyType],
      limit: restOpts[`${shouldParseBodyAs('xml') ? 'xml' : bodyType}Limit`],
      // eslint-disable-next-line unicorn/text-encoding-identifier-case
      encoding: restOpts.encoding || 'utf-8',
    };

    return parser[bodyType](ctx, parserOptions) as Promise<
      Record<string, string>
    >;
  }

  // eslint-disable-next-line func-names
  return async function bodyParser(ctx: Koa.Context, next: Koa.Next) {
    if (
      // method souldn't be parsed
      !parsedMethods.includes(ctx.method.toUpperCase()) ||
      // koa request body already parsed
      ctx.request.body !== undefined ||
      // bodyparser disabled
      ctx.disableBodyParser
    )
      return next();

    // upstream (e.g. a gateway) already parsed the raw request body, reuse it
    // first together with its raw string so downstream signature checks keep
    // working regardless of the patchNode setting
    if (ctx.req.body !== undefined && enableRawChecking) {
      ctx.request.body = ctx.req.body;
      if (ctx.request.rawBody === undefined && ctx.req.rawBody !== undefined) {
        ctx.request.rawBody = ctx.req.rawBody;
      }

      return next();
    }

    // patchNode enabled and raw request already parsed
    if (patchNode && ctx.req.body !== undefined) {
      return next();
    }

    if (ctx.req.closed) {
      ctx.status = 499;
      ctx.body = 'Request already closed';
      return;
    }

    try {
      const response = await parseBody(ctx);
      // patch node
      if (patchNode) {
        ctx.req.body = 'parsed' in response ? response.parsed : {};
        if (ctx.req.rawBody === undefined) ctx.req.rawBody = response.raw;
      }

      // patch koa
      ctx.request.body = 'parsed' in response ? response.parsed : {};
      if (ctx.request.rawBody === undefined) ctx.request.rawBody = response.raw;
    } catch (err: unknown) {
      if (!onError) throw err;
      onError(err as Error, ctx);
    }

    return next();
  };
}
