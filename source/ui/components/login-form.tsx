import React, {useState} from 'react';
import {Box, Text} from 'ink';
import TextInput from './text-input.js';

export default function LoginForm({
	title,
	onSubmit,
}: {
	readonly title: string;
	readonly onSubmit: (username: string, password: string) => void;
}) {
	const [username, setUsername] = useState('');
	const [password, setPassword] = useState('');
	const [step, setStep] = useState<'username' | 'password'>('username');

	return (
		<Box flexDirection="column">
			<Text>{title}</Text>
			{step === 'username' ? (
				<TextInput
					showCursor
					placeholder="Username"
					value={username}
					onChange={setUsername}
					onSubmit={() => {
						if (username.trim()) setStep('password');
					}}
				/>
			) : (
				<TextInput
					mask="*"
					placeholder="Password"
					value={password}
					onChange={setPassword}
					onSubmit={() => {
						if (password) onSubmit(username.trim(), password);
					}}
				/>
			)}
		</Box>
	);
}
