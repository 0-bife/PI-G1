import { createHmac, timingSafeEqual } from 'node:crypto';

export interface MetaBusinessProfile {
  display_phone_number?: string;
  verified_name?: string;
  about?: string;
  address?: string;
  description?: string;
  email?: string;
  profile_picture_url?: string;
  websites?: string[];
  vertical?: string;
}

export interface MetaUpdateBusinessProfileInput {
  about?: string;
  address?: string;
  description?: string;
  email?: string;
  websites?: string[];
  vertical?: string;
}

export interface MetaBlockUserInput {
  user?: string;
  user_id?: string;
}

export interface MetaBlockedUserEntry {
  input: string;
  wa_id?: string;
  user_id?: string;
}

export interface MetaBlockFailureError {
  code?: number;
  message?: string;
  details?: string;
}

export interface MetaFailedBlockUserEntry {
  input: string;
  errors: MetaBlockFailureError[];
}

export interface MetaBlockUsersResult {
  addedUsers: MetaBlockedUserEntry[];
  removedUsers: MetaBlockedUserEntry[];
  failedUsers: MetaFailedBlockUserEntry[];
}

export interface MetaBlockedUsersListItem {
  messaging_product: string;
  wa_id?: string;
  user_id?: string;
}

export interface MetaBlockedUsersPage {
  data: MetaBlockedUsersListItem[];
  paging?: {
    cursors?: {
      after?: string;
      before?: string;
    };
  };
}

export interface DownloadedMedia {
  buffer: Buffer;
  mimeType: string;
  sha256?: string;
}

export class MetaBlockUsersError extends Error {
  readonly statusCode: number;
  readonly providerCode: number | null;
  readonly perUserCode: number | null;

  constructor(
    message: string,
    options: { statusCode: number; providerCode?: number | null; perUserCode?: number | null },
  ) {
    super(message);
    this.name = 'MetaBlockUsersError';
    this.statusCode = options.statusCode;
    this.providerCode = options.providerCode ?? null;
    this.perUserCode = options.perUserCode ?? null;
  }

  get effectiveCode(): number | null {
    return this.perUserCode ?? this.providerCode;
  }
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeBlockEntries(entries: unknown): MetaBlockedUserEntry[] {
  if (!Array.isArray(entries)) return [];
  const list: MetaBlockedUserEntry[] = [];
  for (const item of entries) {
    if (!isObjectRecord(item) || typeof item.input !== 'string') continue;
    list.push({
      input: item.input,
      ...(typeof item.wa_id === 'string' ? { wa_id: item.wa_id } : {}),
      ...(typeof item.user_id === 'string' ? { user_id: item.user_id } : {}),
    });
  }
  return list;
}

function normalizeFailedEntries(entries: unknown): MetaFailedBlockUserEntry[] {
  if (!Array.isArray(entries)) return [];
  const list: MetaFailedBlockUserEntry[] = [];
  for (const item of entries) {
    if (!isObjectRecord(item) || typeof item.input !== 'string') continue;
    const rawErrors = Array.isArray(item.errors) ? item.errors : [];
    const errors: MetaBlockFailureError[] = rawErrors
      .filter(isObjectRecord)
      .map((err) => ({
        ...(Number.isInteger(err.code) ? { code: Number(err.code) } : {}),
      }));
    list.push({ input: item.input, errors });
  }
  return list;
}

function validateBlockUsersPayload(users: MetaBlockUserInput[]): Array<{ user?: string; user_id?: string }> {
  if (!Array.isArray(users) || users.length < 1 || users.length > 1000) {
    throw new Error('block_users must include between 1 and 1000 users.');
  }
  return users.map((entry) => {
    const hasPhone = typeof entry.user === 'string' && entry.user.trim().length > 0;
    const hasBsuid = typeof entry.user_id === 'string' && entry.user_id.trim().length > 0;
    if (!hasPhone && !hasBsuid) {
      throw new Error('Each block_users item requires user or user_id.');
    }
    return {
      ...(hasPhone ? { user: entry.user!.trim() } : {}),
      ...(hasBsuid ? { user_id: entry.user_id!.trim() } : {}),
    };
  });
}

export class WhatsAppClient {
  readonly accessToken: string;
  readonly phoneNumberId: string;
  readonly verifyToken: string;
  readonly appSecret: string;
  readonly graphApiVersion: string;
  private readonly fetch: typeof fetch;

  constructor(config: NodeJS.ProcessEnv = process.env, fetchImpl: typeof fetch = fetch) {
    this.accessToken = config.WHATSAPP_ACCESS_TOKEN || '';
    this.phoneNumberId = config.WHATSAPP_PHONE_NUMBER_ID || '';
    this.verifyToken = config.WHATSAPP_VERIFY_TOKEN || '';
    this.appSecret = config.WHATSAPP_APP_SECRET || '';
    this.graphApiVersion = config.WHATSAPP_API_VERSION || '';
    this.fetch = fetchImpl;
  }

  isConfigured(): boolean {
    return Boolean(this.accessToken && this.phoneNumberId && this.graphApiVersion);
  }

  async getBusinessProfile(): Promise<MetaBusinessProfile | null> {
    if (!this.isConfigured()) return null;

    const baseHeaders = {
      Authorization: `Bearer ${this.accessToken}`,
    };

    const [phoneRes, profileRes] = await Promise.all([
      this.fetch(
        `https://graph.facebook.com/${this.graphApiVersion}/${this.phoneNumberId}?fields=display_phone_number,verified_name`,
        { headers: baseHeaders },
      ).catch(() => null),
      this.fetch(
        `https://graph.facebook.com/${this.graphApiVersion}/${this.phoneNumberId}/whatsapp_business_profile?fields=about,address,description,email,profile_picture_url,websites,vertical`,
        { headers: baseHeaders },
      ).catch(() => null),
    ]);

    const result: MetaBusinessProfile = {};

    if (phoneRes && phoneRes.ok) {
      const phoneData = await phoneRes.json().catch(() => null);
      if (phoneData) {
        if (typeof phoneData.display_phone_number === 'string') {
          result.display_phone_number = phoneData.display_phone_number;
        }
        if (typeof phoneData.verified_name === 'string') {
          result.verified_name = phoneData.verified_name;
        }
      }
    }

    if (profileRes && profileRes.ok) {
      const profileData = await profileRes.json().catch(() => null);
      const profileItem = profileData?.data?.[0];
      if (profileItem && typeof profileItem === 'object') {
        if (typeof profileItem.about === 'string') result.about = profileItem.about;
        if (typeof profileItem.address === 'string') result.address = profileItem.address;
        if (typeof profileItem.description === 'string') result.description = profileItem.description;
        if (typeof profileItem.email === 'string') result.email = profileItem.email;
        if (typeof profileItem.profile_picture_url === 'string') {
          result.profile_picture_url = profileItem.profile_picture_url;
        }
        if (Array.isArray(profileItem.websites)) {
          result.websites = profileItem.websites.filter((w: unknown) => typeof w === 'string');
        }
        if (typeof profileItem.vertical === 'string') result.vertical = profileItem.vertical;
      }
    }

    return result;
  }

  async updateBusinessProfile(input: MetaUpdateBusinessProfileInput): Promise<void> {
    if (!this.isConfigured()) {
      throw new Error('WhatsApp API credentials are not configured.');
    }

    const payload: Record<string, unknown> = {
      messaging_product: 'whatsapp',
    };
    if (input.about !== undefined) payload.about = input.about;
    if (input.address !== undefined) payload.address = input.address;
    if (input.description !== undefined) payload.description = input.description;
    if (input.email !== undefined) payload.email = input.email;
    if (input.websites !== undefined) payload.websites = input.websites;
    if (input.vertical !== undefined) payload.vertical = input.vertical;

    const response = await this.fetch(
      `https://graph.facebook.com/${this.graphApiVersion}/${this.phoneNumberId}/whatsapp_business_profile`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      },
    );

    if (!response.ok) {
      const result = await response.json().catch(() => null);
      const providerError = result?.error;
      const error = new Error('WhatsApp API rejected the profile update.');
      Object.assign(error, { statusCode: response.status });
      if (Number.isInteger(providerError?.code)) Object.assign(error, { providerCode: providerError.code });
      if (Number.isInteger(providerError?.error_subcode)) {
        Object.assign(error, { providerSubcode: providerError.error_subcode });
      }
      throw error;
    }
  }

  async sendTextMessage(to: string, text: string): Promise<string> {
    if (!this.accessToken || !this.phoneNumberId || !this.graphApiVersion) {
      throw new Error('WhatsApp API credentials are not configured.');
    }

    const response = await this.fetch(
      `https://graph.facebook.com/${this.graphApiVersion}/${this.phoneNumberId}/messages`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: to.replace(/^\+/, ''),
          type: 'text',
          text: { body: text },
        }),
      },
    );

    if (!response.ok) {
      const result = await response.json().catch(() => null);
      const providerError = result?.error;
      const error = new Error('WhatsApp API rejected the message.');
      Object.assign(error, { statusCode: response.status });
      if (Number.isInteger(providerError?.code)) Object.assign(error, { providerCode: providerError.code });
      if (Number.isInteger(providerError?.error_subcode)) {
        Object.assign(error, { providerSubcode: providerError.error_subcode });
      }
      throw error;
    }

    const result = await response.json();
    const messageId = result.messages?.[0]?.id;
    if (!messageId) throw new Error('WhatsApp API response did not include a message ID.');
    return messageId;
  }

<<<<<<< HEAD
=======
  private async mutateBlockList(
    method: 'POST' | 'DELETE',
    users: MetaBlockUserInput[],
  ): Promise<MetaBlockUsersResult> {
    if (!this.isConfigured()) {
      throw new Error('WhatsApp API credentials are not configured.');
    }
    const normalizedUsers = validateBlockUsersPayload(users);

    const response = await this.fetch(
      `https://graph.facebook.com/${this.graphApiVersion}/${this.phoneNumberId}/block_users`,
      {
        method,
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          block_users: normalizedUsers,
        }),
      },
    );

    const result: unknown = await response.json().catch(() => null);
    const bodyObj = isObjectRecord(result) ? result : {};
    const blockObj = isObjectRecord(bodyObj.block_users) ? bodyObj.block_users : {};
    const addedUsers = normalizeBlockEntries(blockObj.added_users);
    const removedUsers = normalizeBlockEntries(blockObj.removed_users);
    const failedUsers = normalizeFailedEntries(blockObj.failed_users);
    const providerError = isObjectRecord(bodyObj.error) ? bodyObj.error : null;
    const providerCode = providerError && Number.isInteger(providerError.code)
      ? Number(providerError.code)
      : null;
    const perUserCode = failedUsers[0]?.errors?.[0]?.code ?? null;

    if (!response.ok || failedUsers.length > 0) {
      throw new MetaBlockUsersError(
        method === 'POST'
          ? 'WhatsApp API rejected blocking one or more users.'
          : 'WhatsApp API rejected unblocking one or more users.',
        {
          statusCode: response.ok ? 400 : response.status,
          providerCode,
          perUserCode,
        },
      );
    }

    return { addedUsers, removedUsers, failedUsers };
  }

  async blockUsers(users: MetaBlockUserInput[]): Promise<MetaBlockUsersResult> {
    return this.mutateBlockList('POST', users);
  }

  async unblockUsers(users: MetaBlockUserInput[]): Promise<MetaBlockUsersResult> {
    return this.mutateBlockList('DELETE', users);
  }

  async getBlockedUsers(options: {
    limit?: number;
    after?: string;
    before?: string;
  } = {}): Promise<MetaBlockedUsersPage> {
    if (!this.isConfigured()) {
      throw new Error('WhatsApp API credentials are not configured.');
    }
    const params = new URLSearchParams();
    if (options.limit !== undefined) params.set('limit', String(options.limit));
    if (options.after) params.set('after', options.after);
    if (options.before) params.set('before', options.before);
    const qs = params.toString();

    const response = await this.fetch(
      `https://graph.facebook.com/${this.graphApiVersion}/${this.phoneNumberId}/block_users${qs ? `?${qs}` : ''}`,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
        },
>>>>>>> 7af91e5e15fe521552d1d67f6e8138fcb0b1b108
  async uploadMedia(fileBuffer: Buffer, mimeType: string, filename: string): Promise<string> {
    if (!this.isConfigured()) {
      throw new Error('WhatsApp API credentials are not configured.');
    }

    const form = new FormData();
    form.append('messaging_product', 'whatsapp');
    form.append('type', mimeType);
    form.append('file', new Blob([new Uint8Array(fileBuffer)], { type: mimeType }), filename);

    const response = await this.fetch(
      `https://graph.facebook.com/${this.graphApiVersion}/${this.phoneNumberId}/media`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
        },
        body: form,
      },
    );

    if (!response.ok) {
      const result = await response.json().catch(() => null);
      const providerError = result?.error;
      const error = new Error('WhatsApp API rejected the media upload.');
      Object.assign(error, { statusCode: response.status });
      if (Number.isInteger(providerError?.code)) Object.assign(error, { providerCode: providerError.code });
      if (Number.isInteger(providerError?.error_subcode)) {
        Object.assign(error, { providerSubcode: providerError.error_subcode });
      }
      throw error;
    }

    const result = await response.json();
    if (typeof result?.id !== 'string' || !result.id) {
      throw new Error('WhatsApp API response did not include a media ID.');
    }
    return result.id;
  }

  async sendMediaMessage(
    to: string,
    mediaType: 'image' | 'video' | 'audio',
    mediaId: string,
    caption?: string | null,
  ): Promise<string> {
    if (!this.isConfigured()) {
      throw new Error('WhatsApp API credentials are not configured.');
    }

    const mediaPayload: Record<string, unknown> = { id: mediaId };
    if (caption && (mediaType === 'image' || mediaType === 'video')) {
      mediaPayload.caption = caption;
    }

    const response = await this.fetch(
      `https://graph.facebook.com/${this.graphApiVersion}/${this.phoneNumberId}/messages`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: to.replace(/^\+/, ''),
          type: mediaType,
          [mediaType]: mediaPayload,
        }),
      },
    );

<<<<<<< HEAD
    if (!response.ok) {
      const result = await response.json().catch(() => null);
      const providerError = result?.error;
      const error = new Error('WhatsApp API rejected the media message.');
      Object.assign(error, { statusCode: response.status });
      if (Number.isInteger(providerError?.code)) Object.assign(error, { providerCode: providerError.code });
      if (Number.isInteger(providerError?.error_subcode)) {
        Object.assign(error, { providerSubcode: providerError.error_subcode });
      }
      throw error;
    }

    const result = await response.json();
    const messageId = result.messages?.[0]?.id;
    if (!messageId) throw new Error('WhatsApp API response did not include a message ID.');
    return messageId;
  }

  private async mutateBlockList(
    method: 'POST' | 'DELETE',
    users: MetaBlockUserInput[],
  ): Promise<MetaBlockUsersResult> {
    if (!this.isConfigured()) {
      throw new Error('WhatsApp API credentials are not configured.');
    }
    const normalizedUsers = validateBlockUsersPayload(users);

    const response = await this.fetch(
      `https://graph.facebook.com/${this.graphApiVersion}/${this.phoneNumberId}/block_users`,
      {
        method,
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          block_users: normalizedUsers,
        }),
      },
    );

    const result: unknown = await response.json().catch(() => null);
    const bodyObj = isObjectRecord(result) ? result : {};
    const blockObj = isObjectRecord(bodyObj.block_users) ? bodyObj.block_users : {};
    const addedUsers = normalizeBlockEntries(blockObj.added_users);
    const removedUsers = normalizeBlockEntries(blockObj.removed_users);
    const failedUsers = normalizeFailedEntries(blockObj.failed_users);
    const providerError = isObjectRecord(bodyObj.error) ? bodyObj.error : null;
    const providerCode = providerError && Number.isInteger(providerError.code)
      ? Number(providerError.code)
      : null;
    const perUserCode = failedUsers[0]?.errors?.[0]?.code ?? null;

    if (!response.ok || failedUsers.length > 0) {
      throw new MetaBlockUsersError(
        method === 'POST'
          ? 'WhatsApp API rejected blocking one or more users.'
          : 'WhatsApp API rejected unblocking one or more users.',
        {
          statusCode: response.ok ? 400 : response.status,
          providerCode,
          perUserCode,
        },
      );
    }

    return { addedUsers, removedUsers, failedUsers };
  }

  async blockUsers(users: MetaBlockUserInput[]): Promise<MetaBlockUsersResult> {
    return this.mutateBlockList('POST', users);
  }

  async unblockUsers(users: MetaBlockUserInput[]): Promise<MetaBlockUsersResult> {
    return this.mutateBlockList('DELETE', users);
  }

  async getBlockedUsers(options: {
    limit?: number;
    after?: string;
    before?: string;
  } = {}): Promise<MetaBlockedUsersPage> {
    if (!this.isConfigured()) {
      throw new Error('WhatsApp API credentials are not configured.');
    }
    const params = new URLSearchParams();
    if (options.limit !== undefined) params.set('limit', String(options.limit));
    if (options.after) params.set('after', options.after);
    if (options.before) params.set('before', options.before);
    const qs = params.toString();

    const response = await this.fetch(
      `https://graph.facebook.com/${this.graphApiVersion}/${this.phoneNumberId}/block_users${qs ? `?${qs}` : ''}`,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
        },
      },
    );

=======
>>>>>>> 7af91e5e15fe521552d1d67f6e8138fcb0b1b108
    if (!response.ok) {
      const result: unknown = await response.json().catch(() => null);
      const bodyObj = isObjectRecord(result) ? result : {};
      const providerError = isObjectRecord(bodyObj.error) ? bodyObj.error : null;
      const providerCode = providerError && Number.isInteger(providerError.code)
        ? Number(providerError.code)
        : null;
      throw new MetaBlockUsersError('WhatsApp API rejected fetching blocked users.', {
        statusCode: response.status,
        providerCode,
      });
    }

    const payload: unknown = await response.json().catch(() => ({}));
    const bodyObj = isObjectRecord(payload) ? payload : {};
    const rawData = Array.isArray(bodyObj.data) ? bodyObj.data : [];
    const data: MetaBlockedUsersListItem[] = rawData
      .filter(isObjectRecord)
      .map((item) => ({
        messaging_product: typeof item.messaging_product === 'string' ? item.messaging_product : 'whatsapp',
        ...(typeof item.wa_id === 'string' ? { wa_id: item.wa_id } : {}),
        ...(typeof item.user_id === 'string' ? { user_id: item.user_id } : {}),
      }));

    const pagingObj = isObjectRecord(bodyObj.paging) ? bodyObj.paging : undefined;
    const cursorsObj = pagingObj && isObjectRecord(pagingObj.cursors) ? pagingObj.cursors : undefined;

    return {
      data,
      ...(cursorsObj
        ? {
          paging: {
            cursors: {
              ...(typeof cursorsObj.after === 'string' ? { after: cursorsObj.after } : {}),
              ...(typeof cursorsObj.before === 'string' ? { before: cursorsObj.before } : {}),
            },
          },
        }
        : {}),
    };
  }

<<<<<<< HEAD
  async downloadMedia(mediaId: string): Promise<DownloadedMedia> {
=======
  async downloadMedia(mediaId: string): Promise<DownloadedMedia | null> {
    if (!this.isConfigured() || !mediaId || typeof mediaId !== 'string') return null;

    const metaRes = await this.fetch(
      `https://graph.facebook.com/${this.graphApiVersion}/${encodeURIComponent(mediaId.trim())}`,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
        },
      },
    ).catch(() => null);

    if (!metaRes || !metaRes.ok) return null;
    const metadata: unknown = await metaRes.json().catch(() => null);
    if (!isObjectRecord(metadata) || typeof metadata.url !== 'string') return null;

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(metadata.url);
    } catch {
      return null;
    }
    if (parsedUrl.protocol !== 'https:') return null;

    const mimeType = typeof metadata.mime_type === 'string' ? metadata.mime_type.toLowerCase() : '';
    if (mimeType !== 'image/jpeg' && mimeType !== 'image/png') {
      return null;
    }

    if (typeof metadata.file_size === 'number' && metadata.file_size > MAX_MEDIA_BYTES) {
      return null;
    }

    const binaryRes = await this.fetch(parsedUrl.toString(), {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${this.accessToken}`,
      },
    }).catch(() => null);

    if (!binaryRes || !binaryRes.ok) return null;
    const arrayBuffer = await binaryRes.arrayBuffer().catch(() => null);
    if (!arrayBuffer || arrayBuffer.byteLength === 0 || arrayBuffer.byteLength > MAX_MEDIA_BYTES) {
      return null;
    }

    return {
      buffer: Buffer.from(arrayBuffer),
      mimeType,
      ...(typeof metadata.sha256 === 'string' ? { sha256: metadata.sha256 } : {}),
      const result = await response.json().catch(() => null);
      const providerError = result?.error;
      const error = new Error('WhatsApp API rejected the media message.');
      Object.assign(error, { statusCode: response.status });
      if (Number.isInteger(providerError?.code)) Object.assign(error, { providerCode: providerError.code });
      if (Number.isInteger(providerError?.error_subcode)) {
        Object.assign(error, { providerSubcode: providerError.error_subcode });
      }
      throw error;
    }

    const result = await response.json();
    const messageId = result.messages?.[0]?.id;
    if (!messageId) throw new Error('WhatsApp API response did not include a message ID.');
    return messageId;
  }

  async downloadMedia(mediaId: string): Promise<{ buffer: Buffer; mimeType: string }> {
>>>>>>> 7af91e5e15fe521552d1d67f6e8138fcb0b1b108
    if (!this.accessToken || !this.graphApiVersion) {
      throw new Error('WhatsApp API credentials are not configured.');
    }

    const metaResponse = await this.fetch(
      `https://graph.facebook.com/${this.graphApiVersion}/${encodeURIComponent(mediaId.trim())}`,
      {
        headers: { Authorization: `Bearer ${this.accessToken}` },
      },
    );

    if (!metaResponse.ok) {
      const result = await metaResponse.json().catch(() => null);
      const providerError = result?.error;
      const error = new Error('WhatsApp API failed to locate media.');
      Object.assign(error, {
        statusCode: metaResponse.status,
        stage: 'metadata',
      });
      if (Number.isInteger(providerError?.code)) Object.assign(error, { providerCode: providerError.code });
      if (Number.isInteger(providerError?.error_subcode)) {
        Object.assign(error, { providerSubcode: providerError.error_subcode });
      }
      throw error;
    }

    const metaJson: unknown = await metaResponse.json().catch(() => null);
    const metaObj = isObjectRecord(metaJson) ? metaJson : null;
    const mediaUrl = typeof metaObj?.url === 'string' ? metaObj.url : '';
    if (!mediaUrl) {
      throw new Error('WhatsApp API did not return a media URL.');
    }

    const fileResponse = await this.fetch(mediaUrl, {
      headers: { Authorization: `Bearer ${this.accessToken}` },
    });

    if (!fileResponse.ok) {
      const error = new Error('WhatsApp API failed to download media binary.');
      Object.assign(error, {
        statusCode: fileResponse.status,
        stage: 'binary',
      });
      throw error;
    }

    const arrayBuffer = await fileResponse.arrayBuffer();
    const mimeType = fileResponse.headers.get('content-type')
<<<<<<< HEAD
      || (typeof metaObj?.mime_type === 'string' ? metaObj.mime_type : 'application/octet-stream');
=======
      || (typeof metaJson?.mime_type === 'string' ? metaJson.mime_type : 'application/octet-stream');
>>>>>>> 7af91e5e15fe521552d1d67f6e8138fcb0b1b108

    return {
      buffer: Buffer.from(arrayBuffer),
      mimeType,
<<<<<<< HEAD
      ...(typeof metaObj?.sha256 === 'string' ? { sha256: metaObj.sha256 } : {}),
=======
>>>>>>> 7af91e5e15fe521552d1d67f6e8138fcb0b1b108
    };
  }

  verifyWebhook(mode: unknown, token: unknown, challenge: unknown): string {
    if (!this.verifyToken) throw new Error('WhatsApp webhook verification is not configured.');
    if (mode === 'subscribe' && token === this.verifyToken && typeof challenge === 'string') {
      return challenge;
    }
    throw new Error('Webhook verification failed.');
  }

  verifyWebhookSignature(rawBody: Buffer, signature: string | undefined): boolean {
    if (!this.appSecret || !Buffer.isBuffer(rawBody) || typeof signature !== 'string') return false;
    const expected = `sha256=${createHmac('sha256', this.appSecret).update(rawBody).digest('hex')}`;
    const receivedBuffer = Buffer.from(signature);
    const expectedBuffer = Buffer.from(expected);
    return receivedBuffer.length === expectedBuffer.length
      && timingSafeEqual(receivedBuffer, expectedBuffer);
  }
}
