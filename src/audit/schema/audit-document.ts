import { Document } from 'mongoose';
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

export enum AuditAction {
  DOCUMENT_CREATED = 'DOCUMENT_CREATED',
  /** El reviewer autorizó que el documento salga a firma. */
  DOCUMENT_APPROVED = 'DOCUMENT_APPROVED',
  /** El reviewer negó la autorización: el flujo de firma no llega a empezar. */
  DOCUMENT_APPROVAL_REJECTED = 'DOCUMENT_APPROVAL_REJECTED',
  DOCUMENT_SENT_TO_SIGN = 'DOCUMENT_SENT_TO_SIGN',
  DOCUMENT_SIGNED = 'DOCUMENT_SIGNED',
  DOCUMENT_CANCELLATION_REQUESTED = 'DOCUMENT_CANCELLATION_REQUESTED',
  DOCUMENT_CANCELLED = 'DOCUMENT_CANCELLED',
  DOCUMENT_REJECTED = 'DOCUMENT_REJECTED',
  /** Se envió el código de una invitación individual (`/sign/:token`) al correo del firmante. */
  SIGNING_INVITATION_OTP_SENT = 'SIGNING_INVITATION_OTP_SENT',
  /** Intento de validar ese código: `result` dice si abrió una sesión pública o falló. */
  SIGNING_INVITATION_OTP_VERIFIED = 'SIGNING_INVITATION_OTP_VERIFIED',
  /** Se emitió una invitación nueva: reenvío por integración o renovación de un enlace vencido. */
  SIGNING_INVITATION_ISSUED = 'SIGNING_INVITATION_ISSUED',
  /** El tercero pidió un acceso temporal (`/sign/launch/:token`) para un firmante. */
  SIGNING_LAUNCH_ISSUED = 'SIGNING_LAUNCH_ISSUED',
  /** Un firmante con sesión pública inició su firma (antes de validarla). */
  SIGNING_STARTED = 'SIGNING_STARTED',
  /** La firma de un firmante con sesión pública falló; `result` es `FAILURE`. */
  SIGNING_FAILED = 'SIGNING_FAILED',
  /** Se abrió (o retomó) la verificación de identidad de Didit de un firmante público. */
  IDENTITY_VERIFICATION_STARTED = 'IDENTITY_VERIFICATION_STARTED',
  /** Se comprobó la identidad antes de la firma simple: `result` y `evidence.errorCode`. */
  IDENTITY_VERIFICATION_CHECKED = 'IDENTITY_VERIFICATION_CHECKED',
  /** La validación del certificado o de la firma avanzada falló: `evidence.errorCode`. */
  CERTIFICATE_VALIDATION_FAILED = 'CERTIFICATE_VALIDATION_FAILED',
}

/**
 * Evidencia de una validación o de una firma. Sólo identificadores, hashes y códigos: nada de
 * datos personales, contraseñas, llaves ni tokens.
 */
export interface AuditEvidence {
  /** SHA-256 de la versión del PDF que se firmó. */
  documentHash?: string;
  /** Número de serie del certificado de la e.firma. */
  certificateNumber?: string;
  /** Resultado de la consulta de revocación (OCSP), si el SAT respondió. */
  ocspStatus?: string;
  /** Intento de verificación de identidad (`identity_verifications.id`). */
  identityVerificationId?: string;
  /** Proveedor de la verificación de identidad (`DIDIT`). */
  identityProvider?: string;
  /** Código del error de validación (ver `SIGNING_VALIDATION_ERROR_CODE_ENUM`). */
  errorCode?: string;
}

/** Mecanismo con el que se autenticó quien hizo la operación. */
export enum AUDIT_AUTH_MECHANISM_ENUM {
  /** Sesión de la plataforma (JWT). */
  JWT = 'JWT',
  /** API key de organización (`X-API-Key`). */
  API_KEY = 'API_KEY',
  /** Token de invitación (`/sign/:token`), antes de validar el código. */
  INVITATION_TOKEN = 'INVITATION_TOKEN',
  /** Token de lanzamiento del portal de un tercero (`/sign/launch/:token`), antes del código. */
  LAUNCH_TOKEN = 'LAUNCH_TOKEN',
  /** Sesión pública de firma, abierta al validar el código del correo. */
  PUBLIC_SIGNING_SESSION = 'PUBLIC_SIGNING_SESSION',
}

/**
 * Contexto del actor de una operación auditada. Nunca lleva tokens, códigos ni secretos: sólo
 * identificadores y el user-agent.
 */
export interface AuditActorContext {
  /** `AUTHENTICATED_ACCOUNT`, `PUBLIC_INVITATION` o `INTEGRATION_API_CLIENT`. */
  type: string;
  authMechanism: AUDIT_AUTH_MECHANISM_ENUM;
  apiKeyId?: string;
  invitationId?: string;
  collaboratorId?: string;
  /** Por dónde llegó el firmante a su invitación (`EMAIL` o `THIRD_PARTY_PORTAL`). */
  accessChannel?: string;
  userAgent?: string;
}

/**
 * Sub-esquema de `AuditDocument.actor`. Va como clase propia y no como objeto literal en `@Prop`:
 * en un literal, Mongoose lee la clave `type` del actor como la declaración del tipo del campo y
 * descarta el resto (mecanismo, `apiKeyId`, invitación, colaborador y user-agent).
 */
@Schema({ _id: false })
class AuditActorRecord {
  @Prop({ type: String, required: true })
  type: string;

  @Prop({ type: String, required: true })
  authMechanism: AUDIT_AUTH_MECHANISM_ENUM;

  @Prop({ type: String })
  apiKeyId?: string;

  @Prop({ type: String })
  invitationId?: string;

  @Prop({ type: String })
  collaboratorId?: string;

  @Prop({ type: String })
  accessChannel?: string;

  @Prop({ type: String })
  userAgent?: string;
}

const AuditActorSchema = SchemaFactory.createForClass(AuditActorRecord);

/** Sub-esquema de `AuditDocument.evidence` (clase propia por el mismo motivo que el actor). */
@Schema({ _id: false })
class AuditEvidenceRecord {
  @Prop({ type: String })
  documentHash?: string;

  @Prop({ type: String })
  certificateNumber?: string;

  @Prop({ type: String })
  ocspStatus?: string;

  @Prop({ type: String })
  identityVerificationId?: string;

  @Prop({ type: String })
  identityProvider?: string;

  @Prop({ type: String })
  errorCode?: string;
}

const AuditEvidenceSchema = SchemaFactory.createForClass(AuditEvidenceRecord);

@Schema({ collection: 'audits', timestamps: true })
export class AuditDocument extends Document {
  @Prop({ required: true })
  documentId: string;

  @Prop()
  verificationCodeId?: string;

  @Prop({ required: true })
  ipAddress: string;

  @Prop({ type: [{ userId: String, action: String }], default: [] })
  users: { userId: string; action: AuditAction }[];

  @Prop({ required: true, enum: AuditAction })
  operation: AuditAction;

  @Prop()
  signedAt?: Date;

  /** Evidencia de ubicación declarada por el dispositivo del firmante al momento de firmar. */
  @Prop({
    type: { latitude: Number, longitude: Number, accuracy: Number },
    _id: false,
  })
  geolocation?: { latitude: number; longitude: number; accuracy?: number };

  /** Tipo de firma con el que firmó (`SIMPLE`, `FIEL`, `BIOMETRIC`). Sólo en `DOCUMENT_SIGNED`. */
  @Prop()
  signatureType?: string;

  /**
   * Modalidad con la que firmó: `WITH_ACCOUNT` (sesión en su cuenta) o `WITHOUT_ACCOUNT`
   * (invitado sin cuenta, con código al correo). Sólo en `DOCUMENT_SIGNED`.
   */
  @Prop()
  signingMode?: string;

  /**
   * @deprecated Sólo en los `DOCUMENT_SIGNED` registrados antes de la migración
   * `RenameSigningAuthorizationToSigningMode`, con los valores viejos: `ACCOUNT_SESSION` (hoy
   * `WITH_ACCOUNT`) y `GUEST_EMAIL_OTP` (hoy `WITHOUT_ACCOUNT`). Ningún evento nuevo lo escribe.
   *
   * Esos eventos no se reescriben: `integrityHash`, `chainHash` y `cipher` se calcularon sobre su
   * contenido exacto, y renombrar la clave o cambiar el valor rompería la verificación de toda la
   * cadena del documento. Se leen tal como se guardaron, por eso el campo sigue declarado.
   */
  @Prop()
  signingAuthorization?: string;

  /** Quién hizo la operación y con qué mecanismo (ver `AuditActorContext`). */
  @Prop({ type: AuditActorSchema })
  actor?: AuditActorContext;

  /** `SUCCESS` o `FAILURE`; sólo en las operaciones que pueden fallar después de intentarse. */
  @Prop()
  result?: string;

  /** Evidencia de la validación o de la firma (ver `AuditEvidence`). */
  @Prop({ type: AuditEvidenceSchema })
  evidence?: AuditEvidence;

  @Prop({ required: true })
  chainIndex: number;

  @Prop()
  integrityHash?: string;

  @Prop()
  cipher?: string;

  @Prop()
  chainHash?: string;
}

export const AuditSchema = SchemaFactory.createForClass(AuditDocument);
