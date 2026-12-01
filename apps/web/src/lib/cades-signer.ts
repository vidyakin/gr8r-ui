import type { MarkingEnv } from '@erp/shared';
import bridgeUrl from 'cadesplugin_api.js-actual?url';

export interface SigningCertificate {
  id: string;
  subject: string;
  validTo?: Date;
}

export interface BrowserSigner {
  listCertificates(): Promise<SigningCertificate[]>;
  signDetached(dataBase64: string, certificateId: string): Promise<string>;
}

interface CadesCertificate {
  Thumbprint: Promise<string>;
  SubjectName: Promise<string>;
  ValidFromDate: Promise<Date>;
  ValidToDate: Promise<Date>;
  HasPrivateKey(): Promise<boolean>;
}

interface CadesStore {
  Open(location: number, name: string, mode: number): Promise<void>;
  Close(): Promise<void>;
  Certificates: Promise<{ Count: Promise<number>; Item(index: number): Promise<CadesCertificate> }>;
}

interface CadesPlugin {
  CreateObjectAsync(type: 'CAdESCOM.Store'): Promise<CadesStore>;
  CreateObjectAsync(type: 'CAdESCOM.CPSigner'): Promise<{ propset_Certificate(value: CadesCertificate): Promise<void> }>;
  CreateObjectAsync(type: 'CAdESCOM.CadesSignedData'): Promise<{
    propset_ContentEncoding(value: number): Promise<void>;
    propset_Content(value: string): Promise<void>;
    SignCades(signer: unknown, type: number, detached: boolean): Promise<string>;
  }>;
}

declare global {
  interface Window {
    cadesplugin_skip_extension_install?: boolean;
    cadesplugin?: CadesPlugin | (CadesPlugin & PromiseLike<unknown>);
  }
}

let bridgeLoad: Promise<void> | undefined;

function loadBridge(): Promise<void> {
  if (window.cadesplugin) return Promise.resolve();
  bridgeLoad ??= new Promise<void>((resolve, reject) => {
    window.cadesplugin_skip_extension_install = true;
    const script = document.createElement('script');
    script.src = bridgeUrl;
    script.onload = () => resolve();
    script.onerror = () => {
      script.remove();
      bridgeLoad = undefined;
      reject(new Error('CryptoPro browser bridge is unavailable'));
    };
    document.head.append(script);
  });
  return bridgeLoad;
}

export class CadesBrowserSigner implements BrowserSigner {
  private async withStore<T>(read: (plugin: CadesPlugin, store: CadesStore) => Promise<T>): Promise<T> {
    await loadBridge();
    const plugin = window.cadesplugin;
    if (!plugin) throw new Error('CryptoPro Browser Plug-in is unavailable');
    if ('then' in plugin) await plugin;
    if (!plugin.CreateObjectAsync) throw new Error('CryptoPro Browser Plug-in is unavailable');
    const store = await plugin.CreateObjectAsync('CAdESCOM.Store');
    // CAPICOM_CURRENT_USER_STORE, CAPICOM_MY_STORE, CAPICOM_STORE_OPEN_READ_ONLY.
    await store.Open(2, 'My', 0);
    try {
      return await read(plugin, store);
    } finally {
      await store.Close();
    }
  }

  private async usableCertificates(store: CadesStore) {
    const certificates = await store.Certificates;
    const count = await certificates.Count;
    const now = new Date();
    const usable: { cert: CadesCertificate; validTo: Date }[] = [];
    for (let i = 1; i <= count; i++) {
      const cert = await certificates.Item(i);
      const validTo = new Date(await cert.ValidToDate);
      if (new Date(await cert.ValidFromDate) <= now && now <= validTo && await cert.HasPrivateKey()) usable.push({ cert, validTo });
    }
    return usable;
  }

  async listCertificates(): Promise<SigningCertificate[]> {
    return this.withStore(async (_plugin, store) => Promise.all((await this.usableCertificates(store)).map(async ({ cert, validTo }) => ({
      id: await cert.Thumbprint,
      subject: await cert.SubjectName,
      validTo,
    }))));
  }

  async signDetached(dataBase64: string, certificateId: string): Promise<string> {
    return this.withStore(async (plugin, store) => {
      for (const { cert } of await this.usableCertificates(store)) {
        if (await cert.Thumbprint !== certificateId) continue;
        const signer = await plugin.CreateObjectAsync('CAdESCOM.CPSigner');
        await signer.propset_Certificate(cert);
        const data = await plugin.CreateObjectAsync('CAdESCOM.CadesSignedData');
        await data.propset_ContentEncoding(1); // CADESCOM_BASE64_TO_BINARY
        await data.propset_Content(dataBase64);
        return (await data.SignCades(signer, 1, true)).replace(/\s/g, ''); // CADESCOM_CADES_BES, откреплённая
      }
      throw new Error('Signing certificate is no longer available');
    });
  }
}

export class FakeBrowserSigner implements BrowserSigner {
  constructor(env: MarkingEnv, simulated: boolean) {
    if (env !== 'sandbox' || !simulated) throw new Error('Fake signing requires a simulated sandbox');
  }

  async listCertificates(): Promise<SigningCertificate[]> {
    return [{ id: 'demo', subject: '' }];
  }

  async signDetached(dataBase64: string, certificateId: string): Promise<string> {
    // Демо-подпись возвращает данные как есть: так же подписываются и строка авторизации, и тело документа ЧЗ.
    // Проверяем только, что это непустой base64 — промышленный контур всегда идёт через КриптоПро.
    if (certificateId !== 'demo' || !dataBase64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(dataBase64)) throw new Error('Invalid demo signature payload');
    return dataBase64;
  }
}

/** Демо-подписант документов ЧЗ (вывод из оборота): в песочнице FakeCrpt подписью считает само тело документа.
    Отдельный класс, а не FakeBrowserSigner: там содержимое проверяется как строка авторизации, здесь — любой документ. */
export class FakeDocumentSigner implements BrowserSigner {
  constructor(env: MarkingEnv, simulated: boolean) {
    if (env !== 'sandbox' || !simulated) throw new Error('Fake signing requires a simulated sandbox');
  }

  async listCertificates(): Promise<SigningCertificate[]> {
    return [{ id: 'demo', subject: '' }];
  }

  async signDetached(dataBase64: string, certificateId: string): Promise<string> {
    if (certificateId !== 'demo' || !dataBase64) throw new Error('Invalid demo document');
    return dataBase64;
  }
}
