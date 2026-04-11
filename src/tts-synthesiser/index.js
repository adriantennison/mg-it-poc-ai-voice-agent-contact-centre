/**
 * TTS Synthesiser — ElevenLabs
 * MG IT Solutions | AI Voice Agent POC
 *
 * Receives: response text from LLM orchestrator
 * Returns: base64-encoded MP3 audio for Twilio playback
 * Target: <300ms synthesis latency
 */

const https = require('https');
const { DynamoDBClient, UpdateItemCommand } = require('@aws-sdk/client-dynamodb');
const { marshall } = require('@aws-sdk/util-dynamodb');

const dynamo = new DynamoDBClient({});

const ELEVENLABS_API_KEY = process.env.ELEVENLABS_API_KEY;
const ELEVENLABS_VOICE_ID = process.env.ELEVENLABS_VOICE_ID || 'EXAVITQu4vr4xnSDxMaL'; // Default: UK female
const ELEVENLABS_HOST = 'api.elevenlabs.io';

// Voice settings optimised for contact centre clarity
const VOICE_SETTINGS = {
  stability: 0.75,
  similarity_boost: 0.85,
  style: 0.0,
  use_speaker_boost: true,
};

exports.handler = async (event) => {
  const { callSid, text, voiceId, outputFormat } = JSON.parse(event.body || '{}');

  if (!callSid || !text) {
    return { statusCode: 400, body: JSON.stringify({ error: 'callSid and text required' }) };
  }

  // Sanitise text for voice (remove markdown, truncate if too long)
  const cleanText = sanitiseForVoice(text);
  if (!cleanText) {
    return { statusCode: 400, body: JSON.stringify({ error: 'No speakable text after sanitisation' }) };
  }

  const startTime = Date.now();

  try {
    const audioBuffer = await synthesiseWithElevenLabs(cleanText, voiceId || ELEVENLABS_VOICE_ID, outputFormat || 'mp3_44100_128');
    const latencyMs = Date.now() - startTime;

    // Update session TTS latency metric
    await dynamo.send(new UpdateItemCommand({
      TableName: process.env.CALL_SESSIONS_TABLE,
      Key: marshall({ call_sid: callSid }),
      UpdateExpression: 'SET tts_latency_ms = :l, last_tts_text = :t',
      ExpressionAttributeValues: marshall({
        ':l': latencyMs,
        ':t': cleanText.substring(0, 200), // Store first 200 chars only
      }),
    }));

    console.log(JSON.stringify({
      level: 'INFO',
      event: 'tts_complete',
      callSid,
      textLength: cleanText.length,
      audioBytes: audioBuffer.length,
      latencyMs,
    }));

    return {
      statusCode: 200,
      body: JSON.stringify({
        audioBase64: audioBuffer.toString('base64'),
        contentType: 'audio/mpeg',
        durationEstimateMs: Math.round(cleanText.split(' ').length * 250), // ~250ms per word
        latencyMs,
      }),
    };
  } catch (err) {
    console.error(JSON.stringify({ level: 'ERROR', event: 'tts_error', callSid, error: err.message }));

    // Fallback: return Twilio Polly TTS instruction instead
    return {
      statusCode: 200,
      body: JSON.stringify({
        fallback: true,
        pollyText: cleanText,
        pollyVoice: 'Amy',
        pollyLanguage: 'en-GB',
        error: err.message,
      }),
    };
  }
};

function synthesiseWithElevenLabs(text, voiceId, outputFormat) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({
      text,
      model_id: 'eleven_turbo_v2_5', // Lowest latency model
      voice_settings: VOICE_SETTINGS,
      output_format: outputFormat,
    });

    const options = {
      hostname: ELEVENLABS_HOST,
      path: `/v1/text-to-speech/${voiceId}`,
      method: 'POST',
      headers: {
        'xi-api-key': ELEVENLABS_API_KEY,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
        Accept: 'audio/mpeg',
      },
    };

    const chunks = [];
    const req = https.request(options, (res) => {
      if (res.statusCode !== 200) {
        let errData = '';
        res.on('data', d => { errData += d; });
        res.on('end', () => reject(new Error(`ElevenLabs ${res.statusCode}: ${errData}`)));
        return;
      }
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve(Buffer.concat(chunks)));
    });

    req.on('error', reject);
    req.setTimeout(8000, () => {
      req.destroy();
      reject(new Error('ElevenLabs request timeout'));
    });

    req.write(body);
    req.end();
  });
}

function sanitiseForVoice(text) {
  return text
    .replace(/[*_`#]/g, '')         // Remove markdown
    .replace(/\bhttps?:\/\/\S+/g, '') // Remove URLs
    .replace(/\s+/g, ' ')           // Normalise whitespace
    .trim()
    .substring(0, 500);             // Cap at 500 chars (~2 min speech)
}
