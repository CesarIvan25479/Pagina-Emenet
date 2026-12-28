import { Injectable } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Observable, throwError, of } from 'rxjs';
import { catchError, map } from 'rxjs/operators';
import { environment } from '../../environments/environment';

/** Representación de un mensaje en el chat */
export interface WebchatMessage {
  id: number | string;
  texto: string;
  tipo: 'sent' | 'received';
  timestamp: Date;
  isRead: boolean;
  status: 'sent' | 'delivered' | 'read';
  botones?: WebchatBoton[];
  mediaUrl?: string | null;
  mediaType?: 'image' | 'audio' | 'video' | 'document' | string;
  fileName?: string;
  fileSize?: number;
  mimeType?: string;
}

export interface WebchatUpdatesResult {
  messages: WebchatMessage[];
  unreadCount?: number;
}

/** Botón / quick reply retornado por el bot */
export interface WebchatBoton {
  id: string;
  label: string;
  description?: string;
}

/** Respuesta normalizada del backend */
interface BackendRespuesta {
  id?: string | number;
  texto: string;
  botones: WebchatBoton[];
  mediaUrl: string | null;
  mediaType?: string;
  fileName?: string;
  fileSize?: number;
  mimeType?: string;
}

export interface WebchatSendFileResult {
  messageId?: string;
  fileUrl?: string;
  file?: {
    fileUrl: string;
    fileName: string;
    mediaType: string;
    size: number;
    mimeType: string;
  };
  respuestas: WebchatMessage[];
}

interface WebchatApiResponse {
  success: boolean;
  messageId?: string;
  respuestas: BackendRespuesta[];
  isHistory?: boolean;
  unreadCount?: number;
  historial?: Array<{
    id: number | string;
    texto: string;
    tipo: 'sent' | 'received';
    timestamp: string | Date;
    isRead: boolean;
    status: 'sent' | 'delivered' | 'read';
    botones?: WebchatBoton[];
    mediaUrl?: string | null;
    mediaType?: string;
    fileName?: string;
    fileSize?: number;
    mimeType?: string;
  }>;
  file?: {
    fileUrl: string;
    fileName: string;
    mediaType: string;
    size: number;
    mimeType: string;
  };
  error?: string;
}

@Injectable({
  providedIn: 'root',
})
export class WebchatService {
  /** URL base de neurexa-back. Apunta al endpoint /api/webchat */
  private readonly baseUrl: string;

  /** Identificador de sesión único para este visitante */
  private sessionId: string;

  constructor(private http: HttpClient) {
    const apiBase = this.resolverApiBase();
    this.baseUrl = `${apiBase}/webchat`;
    this.sessionId = this.obtenerOCrearSessionId();
  }

  /** Retorna el sessionId actual del visitante */
  getSessionId(): string {
    return this.sessionId;
  }

  /**
   * Resuelve una URL de media relativa a URL absoluta del backend
   */
  resolverMediaUrl(url?: string | null): string {
    if (!url) return '';
    if (url.startsWith('http://') || url.startsWith('https://') || url.startsWith('blob:') || url.startsWith('data:')) {
      return url;
    }
    const apiBase = this.resolverApiBase();
    const origin = apiBase.replace(/\/api\/?$/, '');
    return `${origin}${url.startsWith('/') ? '' : '/'}${url}`;
  }

  /** Extrae cliente y token firmado (?cliente=01804&t=<hmac>) desde la URL si existen y son válidos */
  extraerCredencialesDeUrl(): { cliente: string; token: string } | null {
    if (typeof window === 'undefined') return null;
    try {
      const params = new URLSearchParams(window.location.search || '');
      const cliente = (params.get('cliente') || '').trim().toUpperCase();
      const token = (params.get('t') || params.get('token') || '').trim();
      if (!cliente || !token) return null;
      if (!/^[A-Z0-9]{4,10}$/i.test(cliente)) return null;
      return { cliente, token };
    } catch {
      return null;
    }
  }

  /**
   * Inicializa la sesión de chat: recupera el historial o genera el menú inicial del bot.
   * Si se recibe `cliente` + `token` firmado, el backend inicia sesión automáticamente.
   */
  inicializarChat(
    nombreVisitante?: string,
    cliente?: string | null,
    token?: string | null
  ): Observable<WebchatMessage[]> {
    return this.http
      .post<WebchatApiResponse>(`${this.baseUrl}/init`, {
        sessionId: this.sessionId,
        name: nombreVisitante || undefined,
        cliente: cliente || undefined,
        t: token || undefined,
      })
      .pipe(
        map((res) => {
          if (res.isHistory && Array.isArray(res.historial) && res.historial.length > 0) {
            return res.historial.map((m) => ({
              id: m.id,
              texto: m.texto || '',
              tipo: m.tipo || 'received',
              timestamp: new Date(m.timestamp),
              isRead: m.isRead !== undefined ? m.isRead : (m.status === 'read'),
              status: (m.status || (m.tipo === 'sent' ? 'delivered' : 'read')) as any,
              botones: this.filtrarBotones(m.botones),
              mediaUrl: this.resolverMediaUrl(m.mediaUrl),
              mediaType: m.mediaType,
              fileName: m.fileName,
              fileSize: m.fileSize,
              mimeType: m.mimeType,
            }));
          }
          return this.mapearRespuesta(res);
        }),
        catchError((err) => this.manejarError(err))
      );
  }

  /**
   * Envía un mensaje de texto al bot y retorna los mensajes de respuesta.
   */
  enviarMensaje(mensaje: string, nombreVisitante?: string): Observable<WebchatMessage[]> {
    return this.http
      .post<WebchatApiResponse>(`${this.baseUrl}/message`, {
        sessionId: this.sessionId,
        message: mensaje,
        name: nombreVisitante || undefined,
      })
      .pipe(
        map((res) => this.mapearRespuesta(res)),
        catchError((err) => this.manejarError(err))
      );
  }

  /**
   * Envía un archivo adjunto (imagen, audio, documento, video) al bot.
   */
  enviarArchivo(file: File | Blob, fileName?: string, caption?: string, nombreVisitante?: string): Observable<WebchatSendFileResult> {
    const formData = new FormData();
    const resolvedName = fileName || (file instanceof File ? file.name : `audio_${Date.now()}.webm`);
    formData.append('file', file, resolvedName);
    formData.append('sessionId', this.sessionId);
    if (caption) formData.append('caption', caption);
    if (nombreVisitante) formData.append('name', nombreVisitante);

    return this.http
      .post<WebchatApiResponse>(`${this.baseUrl}/upload`, formData)
      .pipe(
        map((res) => ({
          messageId: res?.messageId,
          fileUrl: this.resolverMediaUrl(res?.file?.fileUrl),
          file: res?.file ? {
            ...res.file,
            fileUrl: this.resolverMediaUrl(res?.file?.fileUrl),
          } : undefined,
          respuestas: this.mapearRespuesta(res),
        })),
        catchError((err) => {
          console.error('[WebchatService] Error al subir archivo:', err?.message || err);
          return of({
            respuestas: [this.mensajeFallback()],
          });
        })
      );
  }

  /**
   * Envía un clic de botón (quick reply) al bot.
   */
  enviarBoton(buttonId: string, buttonLabel: string): Observable<WebchatMessage[]> {
    return this.http
      .post<WebchatApiResponse>(`${this.baseUrl}/button`, {
        sessionId: this.sessionId,
        buttonId,
        buttonLabel,
      })
      .pipe(
        map((res) => this.mapearRespuesta(res)),
        catchError((err) => this.manejarError(err))
      );
  }

  /**
   * Notifica al backend que el usuario tiene el chat abierto y ha leído los mensajes
   */
  marcarLeido(): Observable<{ success: boolean; updated?: number }> {
    return this.http
      .post<{ success: boolean; updated?: number }>(`${this.baseUrl}/read`, {
        sessionId: this.sessionId,
      })
      .pipe(catchError(() => of({ success: false })));
  }

  /**
   * Consulta mensajes nuevos recibidos posteriores a la fecha o timestamp indicado
   */
  obtenerActualizaciones(afterDate?: Date | string | number, chatVisible?: boolean): Observable<WebchatUpdatesResult> {
    let params: any = {};
    if (afterDate) {
      const d = afterDate instanceof Date ? afterDate.toISOString() : new Date(afterDate).toISOString();
      params.after = d;
    }
    if (chatVisible) {
      params.chatVisible = 'true';
    }

    return this.http
      .get<{ success: boolean; messages: any[]; unreadCount?: number }>(`${this.baseUrl}/updates/${this.sessionId}`, {
        params,
      })
      .pipe(
        map((res) => {
          if (!res?.success || !Array.isArray(res.messages)) {
            return { messages: [], unreadCount: res?.unreadCount };
          }
          const msgs: WebchatMessage[] = res.messages.map((m) => ({
            id: m.id,
            texto: m.texto || '',
            tipo: m.tipo || 'received',
            timestamp: new Date(m.timestamp),
            isRead: m.isRead !== undefined ? m.isRead : (m.status === 'read'),
            status: (m.status || (m.tipo === 'sent' ? 'delivered' : 'read')) as any,
            botones: this.filtrarBotones(m.botones),
            mediaUrl: this.resolverMediaUrl(m.mediaUrl),
            mediaType: m.mediaType,
            fileName: m.fileName,
            fileSize: m.fileSize,
            mimeType: m.mimeType,
          }));
          return { messages: msgs, unreadCount: res.unreadCount };
        }),
        catchError(() => of({ messages: [] }))
      );
  }

  // ── Helpers privados ──────────────────────────────────────────────────────

  /** Filtra botones no deseados en el minibot (planes, cobertura, contratación) */
  private filtrarBotones(botones?: WebchatBoton[]): WebchatBoton[] | undefined {
    if (!botones || !Array.isArray(botones) || botones.length === 0) return undefined;
    const BOTONES_EXCLUIDOS = ['btn_verplanes', 'btn_cobertura', 'btn_servicio'];
    const LABELS_EXCLUIDOS = ['planes disponibles', 'ver cobertura', 'contratacion', 'contratación'];

    const filtrados = botones.filter((b) => {
      const id = String(b.id || '').toLowerCase();
      const label = String(b.label || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');

      if (BOTONES_EXCLUIDOS.includes(id)) return false;
      if (LABELS_EXCLUIDOS.some((l) => label.includes(l.normalize('NFD').replace(/[\u0300-\u036f]/g, '')))) {
        return false;
      }
      return true;
    });

    return filtrados.length > 0 ? filtrados : undefined;
  }

  /** Convierte la respuesta del backend a un array de WebchatMessage */
  private mapearRespuesta(res: WebchatApiResponse): WebchatMessage[] {
    if (!res?.success || !Array.isArray(res.respuestas)) {
      return [this.mensajeFallback()];
    }

    return res.respuestas.map((r, i) => ({
      id: r.id || (Date.now() + i),
      texto: r.texto || '',
      tipo: 'received' as const,
      timestamp: new Date(),
      isRead: true,
      status: 'read' as const,
      botones: this.filtrarBotones(r.botones),
      mediaUrl: this.resolverMediaUrl(r.mediaUrl),
      mediaType: r.mediaType,
      fileName: r.fileName,
      fileSize: r.fileSize,
      mimeType: r.mimeType,
    }));
  }

  private mensajeFallback(): WebchatMessage {
    return {
      id: Date.now(),
      texto: 'Lo siento, no pude procesar tu mensaje. Por favor, intenta de nuevo. 🙏',
      tipo: 'received',
      timestamp: new Date(),
      isRead: true,
      status: 'read',
    };
  }

  private manejarError(err: HttpErrorResponse): Observable<WebchatMessage[]> {
    console.error('[WebchatService] Error al comunicarse con el backend:', err?.message || err);
    return of([this.mensajeFallback()]);
  }

  /** Resuelve la URL base del API de neurexa-back */
  private resolverApiBase(): string {
    if (environment.neurexaApiUrl) {
      return environment.neurexaApiUrl;
    }
    const proto = typeof window !== 'undefined' ? (window?.location?.protocol || 'http:') : 'http:';
    const hostname = typeof window !== 'undefined' ? (window?.location?.hostname || 'localhost') : 'localhost';
    return `${proto}//${hostname}:3001/api`;
  }

  /** Obtiene el sessionId de localStorage o genera uno nuevo */
  private obtenerOCrearSessionId(): string {
    try {
      const stored = localStorage.getItem('emenet_webchat_session');
      if (stored) return stored;

      const newId = this.generarUUID();
      localStorage.setItem('emenet_webchat_session', newId);
      return newId;
    } catch {
      return this.generarUUID();
    }
  }

  /** Genera un UUID v4 */
  private generarUUID(): string {
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      const v = c === 'x' ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }
}
