/**
 * An answer the assistant can explain to the customer, such as "no such
 * order": sent as a 4xx reply of {"error": code, "message": text}. Any other
 * failure reaches the assistant only as "unavailable".
 */
export class ToolError extends Error {
  readonly error: string
  readonly status: number

  constructor(error: string, message = '', status = 422) {
    if (!Number.isInteger(status) || status < 400 || status > 499) {
      throw new RangeError('A tool error must have a 4xx status; the assistant sees other statuses only as "unavailable".')
    }
    super(message)
    this.name = 'ToolError'
    this.error = error
    this.status = status
  }

  static notFound(message = 'Nothing was found for this user.'): ToolError {
    return new ToolError('not_found', message, 404)
  }

  static notSignedIn(message = 'The user is not signed in.'): ToolError {
    return new ToolError('not_signed_in', message, 403)
  }

  static forbidden(message = 'This user may not see this.'): ToolError {
    return new ToolError('forbidden', message, 403)
  }

  static invalid(message: string): ToolError {
    return new ToolError('invalid_arguments', message, 422)
  }

  toJSON(): { error: string; message: string } {
    return { error: this.error, message: this.message }
  }
}
