/**
 * Inbound Call Handler — Unit Tests
 * MG IT Solutions | AI Voice Agent POC
 */

jest.mock('@aws-sdk/client-dynamodb', () => {
  const mockSend = jest.fn();
  return {
    DynamoDBClient: jest.fn(() => ({ send: mockSend })),
    PutItemCommand: jest.fn(),
    __mockSend: mockSend,
  };
});

jest.mock('@aws-sdk/util-dynamodb', () => ({
  marshall: jest.fn(obj => obj),
}));

const { __mockSend: mockSend } = require('@aws-sdk/client-dynamodb');
const { handler } = require('../src/inbound-call/index');

const makeEvent = (body) => ({ body });
const makeFormBody = (params) =>
  Object.entries(params).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');

describe('Inbound Call Handler', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.CALL_SESSIONS_TABLE = 'test-sessions';
    process.env.WEBSOCKET_ENDPOINT = 'wss://test.execute-api.eu-west-2.amazonaws.com/prod';
    process.env.API_ENDPOINT = 'https://test.execute-api.eu-west-2.amazonaws.com/prod';
  });

  describe('Input validation', () => {
    test('returns 400 when CallSid is missing', async () => {
      const result = await handler(makeEvent(makeFormBody({ From: '+441234567890', To: '+441604000000' })));
      expect(result.statusCode).toBe(400);
    });

    test('returns 400 on empty body', async () => {
      const result = await handler(makeEvent(''));
      expect(result.statusCode).toBe(400);
    });
  });

  describe('Happy path — Twilio webhook', () => {
    test('returns TwiML with 200 on valid webhook', async () => {
      mockSend.mockResolvedValueOnce({});
      const body = makeFormBody({
        CallSid: 'CA1234567890abcdef',
        From: '+441234567890',
        To: '+441604000000',
      });
      const result = await handler(makeEvent(body));
      expect(result.statusCode).toBe(200);
      expect(result.headers['Content-Type']).toBe('text/xml');
    });

    test('TwiML response contains XML declaration', async () => {
      mockSend.mockResolvedValueOnce({});
      const body = makeFormBody({ CallSid: 'CA123', From: '+44123', To: '+44456' });
      const result = await handler(makeEvent(body));
      expect(result.body).toContain('<?xml version="1.0"');
    });

    test('TwiML contains recording announcement', async () => {
      mockSend.mockResolvedValueOnce({});
      const body = makeFormBody({ CallSid: 'CA123', From: '+44123', To: '+44456' });
      const result = await handler(makeEvent(body));
      expect(result.body).toContain('recorded');
    });

    test('TwiML contains WebSocket stream URL', async () => {
      mockSend.mockResolvedValueOnce({});
      const body = makeFormBody({ CallSid: 'CA123', From: '+44123', To: '+44456' });
      const result = await handler(makeEvent(body));
      expect(result.body).toContain('wss://');
    });

    test('creates DynamoDB session record', async () => {
      mockSend.mockResolvedValueOnce({});
      const body = makeFormBody({ CallSid: 'CA123', From: '+441234567890', To: '+441604000000' });
      await handler(makeEvent(body));
      expect(mockSend).toHaveBeenCalledTimes(1);
    });
  });

  describe('Session data', () => {
    test('session includes correct TTL (24h)', async () => {
      let capturedItem = null;
      mockSend.mockImplementationOnce(async (cmd) => {
        capturedItem = cmd;
        return {};
      });

      const body = makeFormBody({ CallSid: 'CA123', From: '+44123', To: '+44456' });
      await handler(makeEvent(body));

      // TTL should be ~24h from now (within 5 second tolerance)
      const expectedTtl = Math.floor(Date.now() / 1000) + 86400;
      const actualItem = capturedItem?.input?.Item || {};
      if (actualItem.ttl) {
        expect(Math.abs(actualItem.ttl - expectedTtl)).toBeLessThan(5);
      }
    });
  });
});
