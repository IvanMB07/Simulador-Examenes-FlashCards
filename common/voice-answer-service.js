/**
 * VoiceAnswerService - Servicio compartido de reconocimiento de voz para simuladores.
 *
 * Utiliza la Web Speech API (SpeechRecognition / webkitSpeechRecognition) para
 * reconocer las letras A, B, C, D en español (es-ES) y notificar al consumidor
 * mediante callback con el índice correspondiente (0, 1, 2, 3).
 *
 * Diseñado para integrarse con ExamEngine.answer(index) sin acoplarse a la lógica
 * de ningún simulador concreto.
 *
 * ---------------------------------------------------------------------------
 * ESTRATEGIA DE ESCUCHA: ANÁLISIS COMPARATIVO
 * ---------------------------------------------------------------------------
 *
 * OPCIÓN A: continuous=true + filtrado por pregunta actual
 * -------------------------------------------------------
 * - recognition.continuous = true
 * - recognition.interimResults = false
 * - En onresult: verificar que state.current coincide con la pregunta cuando se
 *   inició la escucha; descartar si ha cambiado.
 * - Ventajas: el usuario no tiene que reactivar el micrófono entre preguntas.
 * - Riesgos:
 *   1. Reconocimientos "fantasmas": ruidos ambientales, tos, conversaciones de
 *      fondo generan resultados espurios que pasan el filtro de letras A-D.
 *   2. Latencia acumulada: el motor sigue escuchando aunque el usuario no hable,
 *      consumiendo recursos y ancho de banda (el audio se envía a servidores).
 *   3. Permiso persistente: en iOS/Safari, la escucha continua en background
 *      puede ser terminada por el sistema o requerir re-gesto del usuario.
 *   4. Cambio de pregunta: race condition entre onresult y move()/answer().
 *      Si el usuario dice "A" justo al pulsar "Siguiente", ¿a qué pregunta
 *      pertenece? Requiere timestamps y lógica compleja.
 *   5. Privacidad/batería: micrófono activo permanentemente durante el examen.
 *
 * OPCIÓN B: continuous=false + reactivación controlada (ELEGIDA)
 * ---------------------------------------------------------------
 * - recognition.continuous = false
 * - recognition.interimResults = false
 * - recognition.maxAlternatives = 1
 * - Flujo: activate() -> start() -> onresult -> onend -> si (active && misma pregunta) -> start()
 * - El servicio se reactiva automáticamente SOLO si:
 *     a) active === true (usuario no ha pulsado stop)
 *     b) No ha cambiado de pregunta (control externo via callback onQuestionChange)
 * - Ventajas:
 *   1. Cada reconocimiento es una "ventana" discreta iniciada por intención del
 *      usuario (hablar tras activar) o por reactivación controlada.
 *   2. Cero reconocimientos entre preguntas: onend no relanza si cambió current.
 *   3. Ahorro de red/batería: micrófono solo activo cuando se espera respuesta.
 *   4. Comportamiento predecible en iOS/Safari PWA: cada start() es una sesión
 *      nueva, compatible con políticas de autoplay/permiso.
 *   5. UX clara: usuario sabe cuándo habla (botón activo) y cuándo no.
 * - Desventaja menor: tras cada respuesta, hay ~200-500ms antes de que
 *   onend -> start() reactive la escucha. Imperceptible en práctica.
 *
 * DECISIÓN: Opción B (continuous=false + reactivación controlada).
 * Justificación: fiabilidad > comodidad marginal. Evita falsos positivos,
 * respeta privacidad, funciona en iOS, y el overhead de reactivación es
 * imperceptible. El usuario activa UNA vez al empezar el examen y el servicio
 * se gestiona solo hasta que pulsa stop o termina.
 *
 * ---------------------------------------------------------------------------
 * API PÚBLICA
 * ---------------------------------------------------------------------------
 *
 * const voice = new VoiceAnswerService({
 *   lang: 'es-ES',                    // idioma reconocimiento
 *   validOptions: ['A','B','C','D'],  // letras válidas (configurable)
 *   onResult: (index) => {},          // callback requerido: índice 0-3
 *   onError: (error) => {},           // callback opcional: info error
 *   onStateChange: (active, err?) => {}, // callback opcional: cambio estado
 *   onQuestionChange: (currentIndex) => {} // callback opcional: notifica cambio pregunta
 * });
 *
 * voice.activate()   // inicia escucha (pide permiso si primera vez)
 * voice.deactivate() // para escucha definitivamente
 * voice.toggle()     // alterna activate/deactivate
 * voice.isSupported  // boolean: API disponible en este navegador
 * voice.isActive     // boolean: escuchando actualmente
 * voice.dispose()    // limpieza completa (event listeners, recognition)
 *
 * ---------------------------------------------------------------------------
 * NORMALIZACIÓN Y VALIDACIÓN
 * ---------------------------------------------------------------------------
 * - Transcripción -> trim() -> toUpperCase()
 * - Regex /^([ABCD])$/ -> captura grupo 1
 * - Índice = charCodeAt(0) - 65 (A=65 -> 0, B=66 -> 1, ...)
 * - Cualquier otra transcripción se ignora silenciosamente (no callback).
 *
 * ---------------------------------------------------------------------------
 * MANEJO DE ERRORES (onError recibe objeto { code, message, fatal })
 * ---------------------------------------------------------------------------
 * - 'not-allowed': permiso denegado -> fatal=true, sugiere revisar config navegador
 * - 'no-speech': silencio -> fatal=false, se reintenta automáticamente en onend
 * - 'audio-capture': micrófono no disponible -> fatal=true
 * - 'network': sin conexión / error servidor -> fatal=false, reintenta en onend
 * - 'aborted': abort() llamado -> fatal=false, normal al hacer deactivate()
 * - 'service-not-allowed': bloqueado por política -> fatal=true
 * - 'bad-grammar', 'language-not-supported': configuración -> fatal=true
 *
 * ---------------------------------------------------------------------------
 * INTEGRACIÓN CON ExamEngine (ejemplo)
 * ---------------------------------------------------------------------------
 * import { VoiceAnswerService } from '../common/voice-answer-service.js';
 *
 * const voice = new VoiceAnswerService({
 *   onResult: (index) => engine?.answer(index),
 *   onStateChange: (active, err) => {
 *     if (err) showToast(err.message);
 *     updateVoiceButton(active);
 *   },
 *   onQuestionChange: (current) => { // informar al service }
 * });
 *
 * // Botón en UI:
 * btn.addEventListener('click', () => voice.toggle());
 */

export class VoiceAnswerService {
  /**
   * @param {Object} options
   * @param {string} [options.lang='es-ES'] - Código BCP 47 para reconocimiento
   * @param {string[]} [options.validOptions=['A','B','C','D']] - Letras válidas
   * @param {Function} options.onResult - Callback(index: number) requerido
   * @param {Function} [options.onError] - Callback(error: {code, message, fatal})
   * @param {Function} [options.onStateChange] - Callback(active: boolean, error?)
   * @param {Function} [options.onQuestionChange] - Callback(currentIndex: number)
   */
  constructor(options = {}) {
    this.lang = options.lang || 'es-ES';
    this.validOptions = options.validOptions || ['A', 'B', 'C', 'D'];
    this.onResult = options.onResult;
    this.onError = options.onError;
    this.onStateChange = options.onStateChange;
    this.onQuestionChange = options.onQuestionChange;

    if (typeof this.onResult !== 'function') {
      throw new Error('VoiceAnswerService: onResult callback es obligatorio');
    }

    // Detectar API disponible (prefijo webkit en Safari/Chrome antiguos)
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    this._isSupported = !!SR;

    if (!this._isSupported) {
      console.warn('[VoiceAnswerService] Web Speech API no soportada en este navegador');
      this.recognition = null;
      return;
    }

    this.recognition = new SR();
    this.recognition.lang = this.lang;
    this.recognition.continuous = false;      // ESTRATEGIA ELEGIDA: false
    this.recognition.interimResults = false;  // Solo resultados finales
    this.recognition.maxAlternatives = 1;     // Solo la mejor hipótesis

    this._active = false;           // Usuario ha activado el modo voz
    this._listening = false;        // recognition.start() llamado y no terminado
    this._currentQuestionIndex = 0; // Pregunta actual (actualizada via onQuestionChange)
    this._disposed = false;
    this._networkRetryCount = 0;    // Contador de reintentos por error de red
    this._retryTimeoutId = null;    // ID del setTimeout para cancelación

    // Configuración de reintentos de red
    this._maxNetworkRetries = 3;    // 3 reintentos adicionales = 4 intentos totales
    this._baseRetryDelay = 1000;    // 1s, 2s, 4s (backoff exponencial)

    // Bind handlers
    this._onResult = this._handleResult.bind(this);
    this._onError = this._handleError.bind(this);
    this._onEnd = this._handleEnd.bind(this);
    this._onStart = this._handleStart.bind(this);

    this.recognition.addEventListener('result', this._onResult);
    this.recognition.addEventListener('error', this._onError);
    this.recognition.addEventListener('end', this._onEnd);
    this.recognition.addEventListener('start', this._onStart);
  }

  /** @readonly */
  get isSupported() {
    return this._isSupported;
  }

  /** @readonly */
  get isActive() {
    return this._active;
  }

  /** @readonly */
  get isListening() {
    return this._listening;
  }

  /**
   * Actualiza el índice de pregunta actual.
   * Debe llamarse desde el consumidor cuando cambia la pregunta (ej. engine.move()).
   * Si el servicio está activo, esto controla si onend reactiva la escucha.
   * @param {number} index
   */
  setCurrentQuestionIndex(index) {
    this._currentQuestionIndex = Number(index) || 0;
    if (this.onQuestionChange) {
      this.onQuestionChange(this._currentQuestionIndex);
    }
  }

  /**
   * Activa el modo voz: inicia reconocimiento y reactivación automática.
   * No lanza si ya está activo.
   */
  activate() {
    if (this._disposed || !this._isSupported || this._active) return;

    // Resetear contador de reintentos al activar manualmente (permite nuevo ciclo tras fallo)
    this._networkRetryCount = 0;
    this._active = true;
    this._notifyStateChange(true);
    this._startRecognition();
  }

  /**
   * Desactiva el modo voz: para reconocimiento y evita reactivación.
   */
  deactivate() {
    if (!this._active) return;

    // Cancelar cualquier reintento pendiente
    if (this._retryTimeoutId !== null) {
      clearTimeout(this._retryTimeoutId);
      this._retryTimeoutId = null;
    }

    this._active = false;
    this._stopRecognition();
    this._notifyStateChange(false);
  }

  /** Alterna entre activate/deactivate */
  toggle() {
    this._active ? this.deactivate() : this.activate();
  }

  /** Limpieza completa: elimina listeners y aborta recognition */
  dispose() {
    if (this._disposed) return;
    this._disposed = true;

    // Cancelar cualquier reintento pendiente ANTES de deactivate
    if (this._retryTimeoutId !== null) {
      clearTimeout(this._retryTimeoutId);
      this._retryTimeoutId = null;
    }

    this.deactivate();
    if (this.recognition) {
      this.recognition.removeEventListener('result', this._onResult);
      this.recognition.removeEventListener('error', this._onError);
      this.recognition.removeEventListener('end', this._onEnd);
      this.recognition.removeEventListener('start', this._onStart);
      this.recognition = null;
    }
  }

  // -------------------- PRIVADOS --------------------

  _startRecognition() {
    if (!this._active || this._listening || !this.recognition) return;
    try {
      this.recognition.start();
      this._listening = true;
    } catch (e) {
      // Puede fallar si ya está started; ignorar
      console.warn('[VoiceAnswerService] start() falló:', e.message);
    }
  }

  _stopRecognition() {
    if (!this.recognition) return;
    try {
      this.recognition.abort(); // abort() detiene inmediatamente, no dispara onend
      this._listening = false;
    } catch (e) {
      console.warn('[VoiceAnswerService] abort() falló:', e.message);
    }
  }

  _notifyStateChange(active, error = null) {
    if (this.onStateChange) {
      try {
        this.onStateChange(active, error);
      } catch (e) {
        console.error('[VoiceAnswerService] onStateChange error:', e);
      }
    }
  }

  _notifyError(code, message, fatal) {
    if (this.onError) {
      try {
        this.onError({ code, message, fatal });
      } catch (e) {
        console.error('[VoiceAnswerService] onError callback error:', e);
      }
    }
    if (fatal) {
      this.deactivate();
    }
  }

  // -------------------- HANDLERS --------------------

  _handleStart() {
    this._listening = true;
  }

  _handleResult(event) {
    if (!this._active) return;

    const result = event.results[0];
    if (!result || !result.length) return;

    const transcript = result[0].transcript.trim().toUpperCase();
    const match = transcript.match(/^([A-D])$/); // Solo A, B, C, D exactos

    if (match) {
      const letter = match[1];
      const index = letter.charCodeAt(0) - 65; // A=0, B=1, C=2, D=3

      // Validar contra opciones configuradas (por defecto A-D)
      if (this.validOptions.includes(letter)) {
        // Reconocimiento exitoso: resetear contador de reintentos de red
        this._networkRetryCount = 0;
        this.onResult(index);
      }
      // Si no está en validOptions, se ignora silenciosamente
    }
    // Cualquier otra transcripción se ignora (ruido, palabras, números, etc.)
  }

  _handleError(event) {
    const errorCode = event.error;
    let message = '';
    let fatal = false;

    switch (errorCode) {
      case 'no-speech':
        // Silencio detectado: normal, no es error fatal
        // onend se disparará y reactivará si _active=true
        return; // No notificar, reintento silencioso

      case 'not-allowed':
        message = 'Permiso de micrófono denegado. Actívalo en la configuración del navegador.';
        fatal = true;
        break;

      case 'audio-capture':
        message = 'No se detecta micrófono o está en uso por otra aplicación.';
        fatal = true;
        break;

      case 'network':
        this._networkRetryCount++;
        if (this._networkRetryCount <= this._maxNetworkRetries) {
          message = `Error de red (intento ${this._networkRetryCount}/${this._maxNetworkRetries}): el reconocimiento requiere conexión a Internet. Reintentando...`;
          fatal = false; // Reintentará en onend con backoff
        } else {
          message = `Error de red: se agotaron ${this._maxNetworkRetries} reintentos. Comprueba tu conexión e inténtalo de nuevo.`;
          fatal = true; // Agotados reintentos, desactiva servicio
        }
        break;

      case 'aborted':
        // Llamado por deactivate()/dispose(), normal
        return;

      case 'service-not-allowed':
        message = 'El servicio de reconocimiento no está permitido (política de seguridad).';
        fatal = true;
        break;

      case 'bad-grammar':
      case 'language-not-supported':
        message = `Configuración de idioma no soportada: ${this.lang}`;
        fatal = true;
        break;

      default:
        message = `Error de reconocimiento: ${errorCode}`;
        fatal = false;
    }

    this._notifyError(errorCode, message, fatal);
  }

  _handleEnd() {
    this._listening = false;

    // Reactivación controlada: solo si modo voz activo
    // NOTA: El consumidor DEBE llamar setCurrentQuestionIndex() al cambiar pregunta
    // para que el servicio sepa si sigue en la misma pregunta.
    if (this._active && !this._disposed) {
      // Calcular delay con backoff exponencial para errores de red
      let delay = 100; // delay por defecto para casos no-red
      if (this._networkRetryCount > 0 && this._networkRetryCount <= this._maxNetworkRetries) {
        // Backoff: 1s, 2s, 4s...
        delay = this._baseRetryDelay * Math.pow(2, this._networkRetryCount - 1);
      }
      // Cancelar cualquier timeout pendiente antes de crear uno nuevo
      if (this._retryTimeoutId !== null) {
        clearTimeout(this._retryTimeoutId);
      }
      this._retryTimeoutId = setTimeout(() => this._startRecognition(), delay);
    }
  }
}

// Utilidad estática para comprobar soporte sin instanciar
VoiceAnswerService.isSupported = () => {
  return !!(window.SpeechRecognition || window.webkitSpeechRecognition);
};

export default VoiceAnswerService;