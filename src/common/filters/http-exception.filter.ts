import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Response } from 'express';

type ErrorResponse = {
  success: false;
  statusCode: number;
  message: string | string[];
  data: null;
};

/** Prisma known-request error codes mapped to client-facing responses. */
const PRISMA_ERROR_MAP: Record<string, [HttpStatus, string]> = {
  P2002: [HttpStatus.CONFLICT, 'A record with these values already exists'],
  P2003: [HttpStatus.CONFLICT, 'Referenced record does not exist or is in use'],
  P2025: [HttpStatus.NOT_FOUND, 'Record not found'],
};

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const context = host.switchToHttp();
    const response = context.getResponse<Response>();

    let statusCode = HttpStatus.INTERNAL_SERVER_ERROR;
    let message: string | string[] = 'Internal server error';

    if (exception instanceof HttpException) {
      statusCode = exception.getStatus();
      const exceptionResponse = exception.getResponse();

      if (typeof exceptionResponse === 'string') {
        message = exceptionResponse;
      } else if (exceptionResponse && typeof exceptionResponse === 'object') {
        const responseMessage = (exceptionResponse as { message?: unknown })
          .message;

        if (Array.isArray(responseMessage)) {
          message = responseMessage.map(String);
        } else if (typeof responseMessage === 'string') {
          message = responseMessage;
        }
      }
    } else {
      const mapped = this.mapPrismaError(exception);
      if (mapped) {
        [statusCode, message] = mapped;
      }
    }

    // Never leak internals to the client, but always keep them for operators.
    if (statusCode >= HttpStatus.INTERNAL_SERVER_ERROR) {
      this.logger.error(
        exception instanceof Error ? exception.message : String(exception),
        exception instanceof Error ? exception.stack : undefined,
      );
    }

    const errorResponse: ErrorResponse = {
      success: false,
      statusCode,
      message,
      data: null,
    };

    response.status(statusCode).json(errorResponse);
  }

  private mapPrismaError(exception: unknown): [HttpStatus, string] | null {
    if (
      exception instanceof Error &&
      exception.name === 'PrismaClientKnownRequestError'
    ) {
      const code = (exception as { code?: unknown }).code;
      if (typeof code === 'string') {
        return PRISMA_ERROR_MAP[code] ?? null;
      }
    }
    return null;
  }
}
