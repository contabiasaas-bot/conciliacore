import https from 'node:https';
import zlib from 'node:zlib';

interface ConsultaSefazPemParams {
  cnpj: string;
  certPem: string;
  keyPem: string;
  ultimoNsu?: string;
  ambiente?: '1' | '2'; // 1 = Produção, 2 = Homologação
  cUFAutor?: string; // Código IBGE do estado (ex: 43 = RS, 35 = SP)
}

export async function consultarNotasSefazPem({
  cnpj,
  certPem,
  keyPem,
  ultimoNsu = '000000000000000',
  ambiente = '1',
  cUFAutor = '43',
}: ConsultaSefazPemParams) {
  const cnpjLimpo = cnpj.replace(/\D/g, '');
  const nsuFormatado = ultimoNsu.padStart(15, '0');

  const soapEnvelope = `<?xml version="1.0" encoding="utf-8"?>
<soap12:Envelope xmlns:xsi="http://w3.org" xmlns:xsd="http://w3.org" xmlns:soap12="http://w3.org">
  <soap12:Body>
    <nfeDistDFeInteresse xmlns="http://portalfiscal.inf.br">
      <nfeDadosMsg>
        <distDFeInt xmlns="http://portalfiscal.inf.br" versao="1.01">
          <tpAmb>${ambiente}</tpAmb>
          <cUFAutor>${cUFAutor}</cUFAutor>
          <CNPJ>${cnpjLimpo}</CNPJ>
          <distNSU>
            <ultNSU>${nsuFormatado}</ultNSU>
          </distNSU>
        </distDFeInt>
      </nfeDadosMsg>
    </nfeDistDFeInteresse>
  </soap12:Body>
</soap12:Envelope>`;

  const hostname =
    ambiente === '1'
      ? 'www1.nfe.fazenda.gov.br'
      : 'hom1.nfe.fazenda.gov.br';

  return new Promise<{
    status: string;
    mensagem: string;
    ultimoNsu: string | null;
    maxNsu: string | null;
    totalNotas: number;
    xmls: string[];
  }>((resolve, reject) => {
    const req = https.request(
      {
        hostname,
        port: 443,
        path: '/NFeDistribuicaoDFe/NFeDistribuicaoDFe.asmx',
        method: 'POST',
        cert: certPem, // Certificado A1 em PEM (.crt)
        key: keyPem,   // Chave privada em PEM (.key)
        headers: {
          'Content-Type': 'application/soap+xml; charset=utf-8',
          'Content-Length': Buffer.byteLength(soapEnvelope),
        },
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => {
          try {
            resolve(processarRetornoSefaz(data));
          } catch (err) {
            reject(err);
          }
        });
      }
    );

    req.on('error', (error) => {
      reject(new Error(`Falha TLS/mTLS com a SEFAZ: ${error.message}`));
    });

    req.write(soapEnvelope);
    req.end();
  });
}

function processarRetornoSefaz(xmlResposta: string) {
  const cStatMatch = xmlResposta.match(/<cStat>(\d+)<\/cStat>/);
  const xMotivoMatch = xmlResposta.match(/<xMotivo>(.*?)<\/xMotivo>/);
  const ultNSUMatch = xmlResposta.match(/<ultNSU>(\d+)<\/ultNSU>/);
  const maxNSUMatch = xmlResposta.match(/<maxNSU>(\d+)<\/maxNSU>/);

  const cStat = cStatMatch ? cStatMatch[1] : 'Erro';
  const xMotivo = xMotivoMatch ? xMotivoMatch[1] : 'Resposta inválida da SEFAZ';

  const docZipRegex = /<docZip[^>]*>([^<]+)<\/docZip>/g;
  const xmlsDescompactados: string[] = [];
  let match;

  while ((match = docZipRegex.exec(xmlResposta)) !== null) {
    const bufferZip = Buffer.from(match[1], 'base64');
    const xmlPuro = zlib.gunzipSync(bufferZip).toString('utf-8');
    xmlsDescompactados.push(xmlPuro);
  }

  return {
    status: cStat,
    mensagem: xMotivo,
    ultimoNsu: ultNSUMatch ? ultNSUMatch[1] : null,
    maxNsu: maxNSUMatch ? maxNSUMatch[1] : null,
    totalNotas: xmlsDescompactados.length,
    xmls: xmlsDescompactados,
  };
}
