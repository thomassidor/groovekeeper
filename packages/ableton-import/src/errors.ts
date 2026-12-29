// The one error the reader throws. `code` says which kind, so a caller never has to read the message.

export type LiveSetErrorCode =
  | 'not-found' // there is no such file
  | 'not-a-file' // it is a folder or something else
  | 'unreadable' // the system would not let the file be read
  | 'not-gzip' // it does not start like a gzip file
  | 'truncated' // the gzip data ends too early
  | 'damaged' // the gzip data is wrong in some other way
  | 'too-large' // unpacking passed the size limit
  | 'too-deep' // elements are nested deeper than the limit
  | 'doctype' // the XML has a DOCTYPE, which Live never writes
  | 'not-xml' // the unpacked data is not well-formed XML, or not UTF-8
  | 'not-live-set'; // well-formed XML, but not a Live Set

export class LiveSetError extends Error {
  readonly code: LiveSetErrorCode;

  constructor(code: LiveSetErrorCode, message: string) {
    super(message);
    this.name = 'LiveSetError';
    this.code = code;
  }
}
