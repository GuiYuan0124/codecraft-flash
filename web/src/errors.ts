export interface FlashFailure {
  code: string;
  stage: string;
  message: string;
  address?: number;
  cleanup?: FlashFailure;
}

/** Machine-readable failure returned by flash, verify or configure. */
export class FlashError extends Error implements FlashFailure {
  readonly code: string;
  readonly stage: string;
  readonly address?: number;
  cleanup?: FlashError;

  constructor(failure: FlashFailure, options?: ErrorOptions) {
    super(failure.message, options);
    this.name = 'FlashError';
    this.code = failure.code;
    this.stage = failure.stage;
    this.address = failure.address;
    if (failure.cleanup) this.cleanup = new FlashError(failure.cleanup);
  }
}

export function hostFailure(code: string, stage: string, message: string, cause?: unknown): FlashError {
  return new FlashError({code,stage,message}, {cause});
}

export function invalidManifest(message: string): FlashError {
  return hostFailure('manifest.invalid','prepare',message);
}
