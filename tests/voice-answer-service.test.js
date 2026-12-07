import test, { describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { VoiceAnswerService } from '../common/voice-answer-service.js';

// Mock global de window para Node.js
globalThis.window = {
  SpeechRecognition: undefined,
  webkitSpeechRecognition: undefined
};

/**
 * Mock mínimo de SpeechRecognition para Node.js
 * Simula los eventos: start, result, error, end
 */
class MockSpeechRecognition {
  constructor() {
    this.lang = '';
    this.continuous = false;
    this.interimResults = false;
    this.maxAlternatives = 1;
    this._listeners = new Map();
    this._started = false;
    this._aborted = false;
  }

  addEventListener(event, handler) {
    if (!this._listeners.has(event)) this._listeners.set(event, new Set());
    this._listeners.get(event).add(handler);
  }

  removeEventListener(event, handler) {
    if (this._listeners.has(event)) {
      this._listeners.get(event).delete(handler);
    }
  }

  dispatchEvent(event) {
    const handlers = this._listeners.get(event.type);
    if (handlers) {
      for (const handler of handlers) {
        handler(event);
      }
    }
    // También llamar a on<event> si existe
    const onHandler = this[`on${event.type}`];
    if (onHandler) onHandler(event);
  }

  start() {
    if (this._aborted) return;
    this._started = true;
    // Simular start asíncrono
    setTimeout(() => {
      if (!this._aborted) {
        this.dispatchEvent({ type: 'start', target: this });
      }
    }, 0);
  }

  abort() {
    this._aborted = true;
    this._started = false;
    // abort() NO dispara onend según especificación
  }

  // Helpers para tests
  simulateResult(transcript) {
    this.dispatchEvent({
      type: 'result',
      results: [{ 0: { transcript }, length: 1 }]
    });
  }

  simulateError(errorCode) {
    this.dispatchEvent({
      type: 'error',
      error: errorCode,
      target: this
    });
  }

  simulateEnd() {
    this._started = false;
    this.dispatchEvent({ type: 'end', target: this });
  }

  reset() {
    this._aborted = false;
    this._started = false;
  }
}

// Guardar original si existe
const OriginalSpeechRecognition = globalThis.window.SpeechRecognition;
const OriginalWebkitSpeechRecognition = globalThis.window.webkitSpeechRecognition;

describe('VoiceAnswerService', () => {
  let MockSR;

  beforeEach(() => {
    MockSR = new MockSpeechRecognition();
    globalThis.window.SpeechRecognition = MockSpeechRecognition;
    globalThis.window.webkitSpeechRecognition = undefined;
  });

  afterEach(() => {
    globalThis.window.SpeechRecognition = OriginalSpeechRecognition;
    globalThis.window.webkitSpeechRecognition = OriginalWebkitSpeechRecognition;
  });

  test('isSupported() detecta API disponible', () => {
    assert.strictEqual(VoiceAnswerService.isSupported(), true);
  });

  test('constructor exige onResult callback', () => {
    assert.throws(
      () => new VoiceAnswerService({}),
      /onResult callback es obligatorio/
    );
  });

  test('constructor acepta onResult válido', () => {
    const voice = new VoiceAnswerService({
      onResult: () => {},
      onError: () => {}
    });
    assert.ok(voice.isSupported);
    voice.dispose();
  });

  describe('Normalización y validación de letras', () => {
    let voice, capturedResults;

    beforeEach(() => {
      capturedResults = [];
      voice = new VoiceAnswerService({
        onResult: (index) => capturedResults.push(index),
        onError: () => {}
      });
      voice.activate();
      // Esperar a que start() complete
      return new Promise(r => setTimeout(r, 10));
    });

    afterEach(() => {
      voice.dispose();
    });

    test('reconoce "A" → índice 0', () => {
      voice.recognition.simulateResult('a');
      assert.deepEqual(capturedResults, [0]);
    });

    test('reconoce "B" → índice 1', () => {
      voice.recognition.simulateResult('b');
      assert.deepEqual(capturedResults, [1]);
    });

    test('reconoce "C" → índice 2', () => {
      voice.recognition.simulateResult('c');
      assert.deepEqual(capturedResults, [2]);
    });

    test('reconoce "D" → índice 3', () => {
      voice.recognition.simulateResult('d');
      assert.deepEqual(capturedResults, [3]);
    });

    test('reconoce mayúsculas "A" → índice 0', () => {
      voice.recognition.simulateResult('A');
      assert.deepEqual(capturedResults, [0]);
    });

    test('reconoce con espacios "  b  " → índice 1', () => {
      voice.recognition.simulateResult('  b  ');
      assert.deepEqual(capturedResults, [1]);
    });

    test('ignora "hola" (no es A-D)', () => {
      voice.recognition.simulateResult('hola');
      assert.deepEqual(capturedResults, []);
    });

    test('ignora "1" (número)', () => {
      voice.recognition.simulateResult('1');
      assert.deepEqual(capturedResults, []);
    });

    test('ignora "E" (fuera de rango)', () => {
      voice.recognition.simulateResult('E');
      assert.deepEqual(capturedResults, []);
    });

    test('ignora "letra a" (frase)', () => {
      voice.recognition.simulateResult('letra a');
      assert.deepEqual(capturedResults, []);
    });

    test('ignora transcripción vacía', () => {
      voice.recognition.simulateResult('');
      assert.deepEqual(capturedResults, []);
    });

    test('respeta validOptions personalizado (solo A y B)', () => {
      const customVoice = new VoiceAnswerService({
        onResult: (i) => capturedResults.push(i),
        onError: () => {},
        validOptions: ['A', 'B']
      });
      customVoice.activate();
      customVoice.recognition.simulateResult('A');
      customVoice.recognition.simulateResult('B');
      customVoice.recognition.simulateResult('C'); // Debe ignorarse
      customVoice.recognition.simulateResult('D'); // Debe ignorarse
      assert.deepEqual(capturedResults, [0, 1]);
      customVoice.dispose();
    });
  });

  describe('Activación y desactivación', () => {
    test('isActive false inicialmente', () => {
      const voice = new VoiceAnswerService({ onResult: () => {}, onError: () => {} });
      assert.strictEqual(voice.isActive, false);
      voice.dispose();
    });

    test('activate() pone isActive true', () => {
      const voice = new VoiceAnswerService({ onResult: () => {}, onError: () => {} });
      voice.activate();
      assert.strictEqual(voice.isActive, true);
      voice.dispose();
    });

    test('deactivate() pone isActive false', () => {
      const voice = new VoiceAnswerService({ onResult: () => {}, onError: () => {} });
      voice.activate();
      voice.deactivate();
      assert.strictEqual(voice.isActive, false);
      voice.dispose();
    });

    test('toggle() alterna estado', () => {
      const voice = new VoiceAnswerService({ onResult: () => {}, onError: () => {} });
      assert.strictEqual(voice.isActive, false);
      voice.toggle();
      assert.strictEqual(voice.isActive, true);
      voice.toggle();
      assert.strictEqual(voice.isActive, false);
      voice.dispose();
    });

    test('activate() idempotente: no reinicia si ya activo', () => {
      const voice = new VoiceAnswerService({ onResult: () => {}, onError: () => {} });
      voice.activate();
      const firstRecognition = voice.recognition;
      voice.activate();
      assert.strictEqual(voice.recognition, firstRecognition);
      voice.dispose();
    });

    test('deactivate() idempotente: no falla si ya inactivo', () => {
      const voice = new VoiceAnswerService({ onResult: () => {}, onError: () => {} });
      voice.deactivate(); // No debe lanzar
      assert.strictEqual(voice.isActive, false);
      voice.dispose();
    });
  });

  describe('Gestión de errores', () => {
    let voice, capturedErrors;

    beforeEach(() => {
      capturedErrors = [];
      voice = new VoiceAnswerService({
        onResult: () => {},
        onError: (err) => capturedErrors.push(err)
      });
      voice.activate();
      return new Promise(r => setTimeout(r, 10));
    });

    afterEach(() => {
      voice.dispose();
    });

    test('error "not-allowed" → fatal=true, desactiva servicio', () => {
      voice.recognition.simulateError('not-allowed');
      assert.strictEqual(capturedErrors.length, 1);
      assert.strictEqual(capturedErrors[0].code, 'not-allowed');
      assert.strictEqual(capturedErrors[0].fatal, true);
      assert.strictEqual(voice.isActive, false);
    });

    test('error "audio-capture" → fatal=true, desactiva servicio', () => {
      voice.recognition.simulateError('audio-capture');
      assert.strictEqual(capturedErrors[0].fatal, true);
      assert.strictEqual(voice.isActive, false);
    });

    test('error "service-not-allowed" → fatal=true', () => {
      voice.recognition.simulateError('service-not-allowed');
      assert.strictEqual(capturedErrors[0].fatal, true);
    });

    test('error "bad-grammar" → fatal=true', () => {
      voice.recognition.simulateError('bad-grammar');
      assert.strictEqual(capturedErrors[0].fatal, true);
    });

    test('error "language-not-supported" → fatal=true', () => {
      voice.recognition.simulateError('language-not-supported');
      assert.strictEqual(capturedErrors[0].fatal, true);
    });

    test('error "network" → fatal=false, NO desactiva', () => {
      voice.recognition.simulateError('network');
      assert.strictEqual(capturedErrors[0].code, 'network');
      assert.strictEqual(capturedErrors[0].fatal, false);
      assert.strictEqual(voice.isActive, true); // Sigue activo
    });

    test('error "no-speech" → NO notifica (reintento silencioso)', () => {
      voice.recognition.simulateError('no-speech');
      assert.strictEqual(capturedErrors.length, 0); // No notifica
      assert.strictEqual(voice.isActive, true);
    });

    test('error "aborted" → NO notifica (normal al deactivate)', () => {
      voice.recognition.simulateError('aborted');
      assert.strictEqual(capturedErrors.length, 0);
    });

    test('error desconocido → fatal=false', () => {
      voice.recognition.simulateError('unknown-error');
      assert.strictEqual(capturedErrors[0].fatal, false);
    });
  });

  describe('Reintentos de red con backoff', () => {
    test('error "network" → reintenta con backoff 1s, 2s, 4s', () => {
      const voice = new VoiceAnswerService({ onResult: () => {}, onError: () => {} });
      voice.activate();

      // Mock del setTimeout para capturar delays
      const originalSetTimeout = globalThis.setTimeout;
      const timeouts = [];
      globalThis.setTimeout = (fn, delay) => {
        timeouts.push(delay);
        return originalSetTimeout(fn, delay);
      };

      // Simular error de red 3 veces (debe reintentar)
      voice.recognition.simulateError('network');
      voice.recognition.simulateEnd();
      voice.recognition.simulateError('network');
      voice.recognition.simulateEnd();
      voice.recognition.simulateError('network');
      voice.recognition.simulateEnd();

      // Esperar a que se programen los timeouts
      return new Promise(r => setTimeout(r, 50)).then(() => {
        globalThis.setTimeout = originalSetTimeout;
        // Verificar backoff: 1s, 2s, 4s (aprox, el 4to es fatal)
        assert.ok(timeouts.some(d => d >= 900 && d <= 1100), 'Primer reintento ~1s');
        assert.ok(timeouts.some(d => d >= 1900 && d <= 2100), 'Segundo reintento ~2s');
        assert.ok(timeouts.some(d => d >= 3900 && d <= 4100), 'Tercer reintento ~4s');
        voice.dispose();
      });
    });

    test('error "network" 4 veces → fatal=true y desactiva servicio', () => {
      const capturedErrors = [];
      const voice = new VoiceAnswerService({
        onResult: () => {},
        onError: (err) => capturedErrors.push(err)
      });
      voice.activate();

      // 4 errores de red (1 inicial + 3 reintentos = 4to fatal)
      voice.recognition.simulateError('network');
      voice.recognition.simulateEnd();
      voice.recognition.simulateError('network');
      voice.recognition.simulateEnd();
      voice.recognition.simulateError('network');
      voice.recognition.simulateEnd();
      voice.recognition.simulateError('network'); // 4to error → fatal

      assert.strictEqual(capturedErrors.length, 4);
      // Los primeros 3 no fatales
      assert.strictEqual(capturedErrors[0].fatal, false);
      assert.strictEqual(capturedErrors[1].fatal, false);
      assert.strictEqual(capturedErrors[2].fatal, false);
      // El 4to fatal
      assert.strictEqual(capturedErrors[3].fatal, true);
      assert.ok(capturedErrors[3].message.includes('agotaron'));
      assert.strictEqual(voice.isActive, false);
      voice.dispose();
    });

    test('deactivate() cancela reintento pendiente', () => {
      let startCount = 0;
      const OriginalStart = MockSpeechRecognition.prototype.start;
      MockSpeechRecognition.prototype.start = function() {
        startCount++;
        return OriginalStart.call(this);
      };

      const voice = new VoiceAnswerService({ onResult: () => {}, onError: () => {} });
      voice.activate();
      voice.recognition.simulateError('network');
      voice.recognition.simulateEnd(); // Programa reintento
      voice.deactivate(); // Debe cancelar el reintento

      return new Promise(r => setTimeout(r, 200)).then(() => {
        assert.strictEqual(startCount, 1); // Solo start inicial, sin reactivación
        MockSpeechRecognition.prototype.start = OriginalStart;
        voice.dispose();
      });
    });

    test('dispose() cancela reintento pendiente', () => {
      let startCount = 0;
      const OriginalStart = MockSpeechRecognition.prototype.start;
      MockSpeechRecognition.prototype.start = function() {
        startCount++;
        return OriginalStart.call(this);
      };

      const voice = new VoiceAnswerService({ onResult: () => {}, onError: () => {} });
      voice.activate();
      voice.recognition.simulateError('network');
      voice.recognition.simulateEnd(); // Programa reintento
      voice.dispose(); // Debe cancelar el reintento

      return new Promise(r => setTimeout(r, 200)).then(() => {
        assert.strictEqual(startCount, 1); // Solo start inicial, sin reactivación
        MockSpeechRecognition.prototype.start = OriginalStart;
      });
    });

    test('activate() tras fallo fatal por red → resetea contador y permite nuevo intento', () => {
      const voice = new VoiceAnswerService({ onResult: () => {}, onError: () => {} });
      voice.activate();

      // Agotar reintentos (4 errores)
      for (let i = 0; i < 4; i++) {
        voice.recognition.simulateError('network');
        voice.recognition.simulateEnd();
      }
      assert.strictEqual(voice.isActive, false); // Desactivado por fatal

      // Nueva activación manual
      voice.activate();
      assert.strictEqual(voice.isActive, true); // Permitido

      // Debe poder reconocer tras nueva activación
      const captured = [];
      voice.onResult = (i) => captured.push(i);
      voice.recognition.simulateResult('A');
      assert.deepEqual(captured, [0]);

      voice.dispose();
    });

    test('reconocimiento exitoso resetea contador de reintentos', () => {
      const voice = new VoiceAnswerService({ onResult: () => {}, onError: () => {} });
      voice.activate();

      // Provocar 2 errores de red (contador = 2)
      voice.recognition.simulateError('network');
      voice.recognition.simulateEnd();
      voice.recognition.simulateError('network');
      voice.recognition.simulateEnd();

      // Reconocimiento exitoso
      const captured = [];
      voice.onResult = (i) => captured.push(i);
      voice.recognition.simulateResult('B');
      assert.deepEqual(captured, [1]);

      // Nuevo error de red → debe ser intento 1 de nuevo (backoff 1s)
      const timeouts = [];
      const originalSetTimeout = globalThis.setTimeout;
      globalThis.setTimeout = (fn, delay) => {
        timeouts.push(delay);
        return originalSetTimeout(fn, delay);
      };

      voice.recognition.simulateError('network');
      voice.recognition.simulateEnd();

      return new Promise(r => setTimeout(r, 50)).then(() => {
        globalThis.setTimeout = originalSetTimeout;
        // Debe usar delay de 1er reintento (~1s), no 3er (~4s)
        assert.ok(timeouts.some(d => d >= 900 && d <= 1100), 'Backoff reseteado a ~1s');
        voice.dispose();
      });
    });
  });

  describe('dispose() y limpieza', () => {
    test('dispose() pone isActive false y limpia recognition', () => {
      const voice = new VoiceAnswerService({ onResult: () => {}, onError: () => {} });
      voice.activate();
      voice.dispose();
      assert.strictEqual(voice.isActive, false);
      assert.strictEqual(voice.recognition, null);
    });

    test('dispose() idempotente: no falla al llamar dos veces', () => {
      const voice = new VoiceAnswerService({ onResult: () => {}, onError: () => {} });
      voice.dispose();
      voice.dispose(); // No debe lanzar
      assert.strictEqual(voice.recognition, null);
    });

    test('después de dispose(), activate() no hace nada', () => {
      const voice = new VoiceAnswerService({ onResult: () => {}, onError: () => {} });
      voice.dispose();
      voice.activate();
      assert.strictEqual(voice.isActive, false);
    });
  });

  describe('Ausencia de resultados tras desactivación', () => {
    test('onResult NO se llama si voz desactivada antes del resultado', () => {
      const captured = [];
      const voice = new VoiceAnswerService({
        onResult: (i) => captured.push(i),
        onError: () => {}
      });
      voice.activate();
      voice.deactivate();
      voice.recognition.simulateResult('A');
      assert.deepEqual(captured, []);
      voice.dispose();
    });

    test('onResult NO se llama después de dispose()', () => {
      const captured = [];
      const voice = new VoiceAnswerService({
        onResult: (i) => captured.push(i),
        onError: () => {}
      });
      voice.activate();
      const recognition = voice.recognition; // Guardar referencia antes de dispose
      voice.dispose();
      recognition.simulateResult('A');
      assert.deepEqual(captured, []);
    });
  });

  describe('Ausencia de reactivación tras deactivate()', () => {
    test('onend NO reactiva si _active=false', () => {
      let startCount = 0;
      const OriginalStart = MockSpeechRecognition.prototype.start;
      MockSpeechRecognition.prototype.start = function() {
        startCount++;
        return OriginalStart.call(this);
      };

      const voice = new VoiceAnswerService({ onResult: () => {}, onError: () => {} });
      voice.activate();
      voice.deactivate();
      voice.recognition.simulateEnd();
      
      // Esperar un poco para el setTimeout de 100ms en _handleEnd
      return new Promise(r => setTimeout(r, 150)).then(() => {
        assert.strictEqual(startCount, 1); // Solo el start inicial
        MockSpeechRecognition.prototype.start = OriginalStart;
        voice.dispose();
      });
    });

    test('reactivación SÍ ocurre si sigue activo tras onend (misma pregunta)', () => {
      let startCount = 0;
      const OriginalStart = MockSpeechRecognition.prototype.start;
      MockSpeechRecognition.prototype.start = function() {
        startCount++;
        return OriginalStart.call(this);
      };

      const voice = new VoiceAnswerService({ onResult: () => {}, onError: () => {} });
      // Aplicar wrapper ANTES de activate para capturar la primera llamada
      voice.activate();
      // Esperar a que el start inicial se complete
      return new Promise(r => setTimeout(r, 20)).then(() => {
        voice.recognition.simulateEnd();
        // Esperar a que el setTimeout de 100ms en _handleEnd complete
        return new Promise(r => setTimeout(r, 150));
      }).then(() => {
        assert.strictEqual(startCount, 2); // start inicial + reactivación
        MockSpeechRecognition.prototype.start = OriginalStart;
        voice.dispose();
      });
    });
  });

  describe('setCurrentQuestionIndex()', () => {
    test('actualiza índice interno y llama onQuestionChange', () => {
      let notifiedIndex = null;
      const voice = new VoiceAnswerService({
        onResult: () => {},
        onError: () => {},
        onQuestionChange: (idx) => { notifiedIndex = idx; }
      });
      voice.setCurrentQuestionIndex(5);
      assert.strictEqual(notifiedIndex, 5);
      voice.dispose();
    });

    test('acepta índice 0', () => {
      let notifiedIndex = null;
      const voice = new VoiceAnswerService({
        onResult: () => {},
        onError: () => {},
        onQuestionChange: (idx) => { notifiedIndex = idx; }
      });
      voice.setCurrentQuestionIndex(0);
      assert.strictEqual(notifiedIndex, 0);
      voice.dispose();
    });
  });

  describe('isSupported estático sin instanciar', () => {
    test('VoiceAnswerService.isSupported() funciona sin constructor', () => {
      // Mock ya está activo en beforeEach
      assert.strictEqual(VoiceAnswerService.isSupported(), true);
    });

    test('devuelve false si no hay SpeechRecognition ni webkitSpeechRecognition', () => {
      globalThis.window.SpeechRecognition = undefined;
      globalThis.window.webkitSpeechRecognition = undefined;
      assert.strictEqual(VoiceAnswerService.isSupported(), false);
      // Restaurar para afterEach
      globalThis.window.SpeechRecognition = OriginalSpeechRecognition;
    });
  });
});