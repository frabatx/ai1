import React from 'react';
import {logIn} from '../../connectors/whatsapp/login.js';
import QrLogin from '../../ui/components/qr-login.js';

export const description = 'Link this computer to WhatsApp on your phone';

const steps = [
	'Open WhatsApp on your phone',
	'Go to Settings, Linked devices, Link a device',
	'Frame this code',
];

export default function LoginWhatsApp() {
	return (
		<QrLogin
			title="Log in to WhatsApp"
			steps={steps}
			logIn={async screen => logIn(screen)}
		/>
	);
}
