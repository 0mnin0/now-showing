// Every error a person can meet says what went wrong and what to do next.
export const EXIT = { ok: 0, failed: 1, usage: 2, missing: 3, refused: 4, unreachable: 5 };

export class NsError extends Error {
  constructor(message, { next = '', exit = EXIT.failed, details = undefined } = {}) {
    super(message);
    this.name = 'NsError';
    this.next = next;
    this.exit = exit;
    this.details = details;
  }
}
