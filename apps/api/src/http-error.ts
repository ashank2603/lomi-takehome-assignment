import type { FastifyError, FastifyInstance, FastifyReply } from "fastify";
import type { ApiErrorBody } from "@lomi/contracts";

export function sendError(
  reply: FastifyReply,
  statusCode: 400 | 401 | 404 | 409 | 413,
  errorCode: string,
  message: string,
): FastifyReply {
  const body: ApiErrorBody = { error: { code: errorCode, message } };
  return reply.status(statusCode).send(body);
}

export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((error: FastifyError, request, reply) => {
    if (error.code === "FST_REQ_FILE_TOO_LARGE" || error.code === "FST_ERR_CTP_BODY_TOO_LARGE") {
      return sendError(reply, 413, "file_too_large", "PDF exceeds the upload size limit");
    }

    if (error.code === "FST_FILES_LIMIT") {
      return sendError(reply, 400, "invalid_file", "Only one PDF can be uploaded");
    }

    if (error.code === "FST_INVALID_MULTIPART_CONTENT_TYPE") {
      return sendError(reply, 400, "invalid_request", "Expected multipart form data");
    }

    const statusCode = error.statusCode ?? 500;
    if (statusCode >= 500) {
      request.log.error(error);
      return reply.status(500).send({
        error: { code: "internal_error", message: "Internal server error" },
      } satisfies ApiErrorBody);
    }

    return reply.status(statusCode).send({
      error: { code: "invalid_request", message: error.message },
    } satisfies ApiErrorBody);
  });
}
