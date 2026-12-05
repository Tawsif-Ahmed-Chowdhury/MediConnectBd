import QRCode from 'qrcode';

window.PatientPassportQr = {
  toDataURL(value) {
    return QRCode.toDataURL(value, {
      errorCorrectionLevel: 'M',
      margin: 1,
      width: 240
    });
  }
};
