import {useCallback, useEffect, useState} from 'react';

const INFO_MS = 3000;
const ERROR_MS = 10_000;

export type Notice = {readonly text: string; readonly isError: boolean};

/** The latest thing to tell the user, for as long as it takes to read it. */
export function useNotice() {
	const [notice, setNotice] = useState<Notice | undefined>(undefined);
	const showMessage = useCallback((text: string) => {
		setNotice({text, isError: false});
	}, []);
	const showError = useCallback((text: string) => {
		setNotice({text, isError: true});
	}, []);

	useEffect(() => {
		if (!notice) return;
		const timer = setTimeout(
			() => {
				setNotice(undefined);
			},
			notice.isError ? ERROR_MS : INFO_MS,
		);
		return () => {
			clearTimeout(timer);
		};
	}, [notice]);

	return {notice, showMessage, showError};
}
