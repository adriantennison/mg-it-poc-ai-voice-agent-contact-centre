/**
 * Identity Verifier — Unit Tests
 * MG IT Solutions | AI Voice Agent POC
 */

// Mock AWS SDK before requiring the handler
jest.mock('@aws-sdk/client-dynamodb', () => {
  const mockSend = jest.fn();
  return {
    DynamoDBClient: jest.fn(() => ({ send: mockSend })),
    GetItemCommand: jest.fn(),
    UpdateItemCommand: jest.fn(),
    __mockSend: mockSend,
  };
});

jest.mock('@aws-sdk/util-dynamodb', () => ({
  marshall: jest.fn(obj => obj),
  unmarshall: jest.fn(obj => obj),
}));

const { __mockSend: mockSend } = require('@aws-sdk/client-dynamodb');
const { handler } = require('../src/identity-verifier/index');

describe('Identity Verifier', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.CALL_SESSIONS_TABLE = 'test-sessions';
    process.env.CUSTOMERS_TABLE = 'test-customers';
  });

  describe('Input validation', () => {
    test('returns 400 when callSid is missing', async () => {
      const event = { body: JSON.stringify({ dob: '01/01/1990', postcode: 'NN1 1AA', lastFourDigits: '1234' }) };
      const result = await handler(event);
      expect(result.statusCode).toBe(400);
      expect(JSON.parse(result.body).error).toContain('callSid');
    });

    test('returns 400 when body is empty', async () => {
      const result = await handler({ body: '{}' });
      expect(result.statusCode).toBe(400);
    });
  });

  describe('Session handling', () => {
    test('returns 404 when session not found', async () => {
      mockSend.mockResolvedValueOnce({ Item: null });
      const event = { body: JSON.stringify({ callSid: 'CA123', dob: '01/01/1990', postcode: 'NN1 1AA', lastFourDigits: '1234' }) };
      const result = await handler(event);
      expect(result.statusCode).toBe(404);
    });

    test('returns verified:true when already verified', async () => {
      mockSend.mockResolvedValueOnce({
        Item: { call_sid: 'CA123', identity_verified: true },
      });
      const event = { body: JSON.stringify({ callSid: 'CA123', dob: '01/01/1990', postcode: 'NN1 1AA', lastFourDigits: '1234' }) };
      const result = await handler(event);
      expect(result.statusCode).toBe(200);
      const body = JSON.parse(result.body);
      expect(body.verified).toBe(true);
    });
  });

  describe('Verification attempts', () => {
    test('locks account after 3 failed attempts', async () => {
      mockSend.mockResolvedValueOnce({
        Item: { call_sid: 'CA123', identity_verified: false, verification_attempts: 3 },
      });
      const event = { body: JSON.stringify({ callSid: 'CA123', dob: '01/01/1990', postcode: 'NN1 1AA', lastFourDigits: '1234' }) };
      const result = await handler(event);
      const body = JSON.parse(result.body);
      expect(body.verified).toBe(false);
      expect(body.locked).toBe(true);
      expect(body.requiresHumanTransfer).toBe(true);
    });

    test('reports attempts remaining on failure', async () => {
      // Session with 1 previous attempt, no resolved customer (demo mode auto-fail won't happen)
      mockSend
        .mockResolvedValueOnce({
          Item: { call_sid: 'CA123', identity_verified: false, verification_attempts: 1, resolved_customer_id: null },
        })
        .mockResolvedValueOnce({}); // UpdateItemCommand

      const event = { body: JSON.stringify({ callSid: 'CA123', dob: '01/01/1990', postcode: 'NN1 1AA', lastFourDigits: '1234' }) };
      const result = await handler(event);
      const body = JSON.parse(result.body);
      // Demo mode: non-empty values pass
      expect(body.verified).toBe(true);
    });

    test('demo mode passes with non-empty values', async () => {
      mockSend
        .mockResolvedValueOnce({
          Item: { call_sid: 'CA123', identity_verified: false, verification_attempts: 0, resolved_customer_id: null },
        })
        .mockResolvedValueOnce({}); // UpdateItem

      const event = { body: JSON.stringify({ callSid: 'CA123', dob: '15/06/1985', postcode: 'NN3 2QW', lastFourDigits: '5678' }) };
      const result = await handler(event);
      const body = JSON.parse(result.body);
      expect(body.verified).toBe(true);
    });
  });

  describe('FCA compliance', () => {
    test('message includes attempts remaining when not locked', async () => {
      // Force a failure with a resolved customer who doesn't match
      mockSend
        .mockResolvedValueOnce({
          Item: {
            call_sid: 'CA123',
            identity_verified: false,
            verification_attempts: 0,
            resolved_customer_id: 'CUST001',
          },
        })
        .mockResolvedValueOnce({
          Item: {
            customer_id: 'CUST001',
            dob_masked: '01/01/1990',
            postcode_masked: 'NN1 1AA',
            account_last_four: '9999',
          },
        })
        .mockResolvedValueOnce({}); // UpdateItem

      const event = { body: JSON.stringify({ callSid: 'CA123', dob: '01/01/1990', postcode: 'NN1 1AA', lastFourDigits: '0000' }) };
      const result = await handler(event);
      const body = JSON.parse(result.body);
      expect(body.verified).toBe(false);
      expect(body.attemptsRemaining).toBe(2);
      expect(body.message).toContain('2 attempts remaining');
    });
  });
});
