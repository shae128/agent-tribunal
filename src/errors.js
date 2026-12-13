export const EXIT = { approved: 0, usage: 1, failed: 2, needsOwner: 3, yourTurn: 4, noGo: 5 };

export class TribunalError extends Error {
  constructor(message, code = EXIT.failed) {
    super(message);
    this.code = code;
  }
}
