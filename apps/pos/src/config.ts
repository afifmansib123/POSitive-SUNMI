// Where the app finds the backend, and who it is - for development only.
// A real terminal is signed in by a manager and bound to its own serial number (chapter 14).
// Here it borrows the seeded shop DH01 and its seeded counter terminal.
//
// "localhost" on the device is the device itself. `adb reverse tcp:3000 tcp:3000` makes the
// device's port 3000 lead through the USB cable to the backend on the development computer.
export const DEV = {
  api: 'http://localhost:3000/v1',
  login: 'owner@positive.test',
  password: 'owner-password',
  shopCode: 'DH01',
  terminalSerial: 'TEST-D3PRO-0001',
  cashierPin: '2222',
};
