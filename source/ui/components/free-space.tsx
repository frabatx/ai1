import React, {useEffect, useRef, type ReactNode} from 'react';
import {Box, useBoxMetrics, type DOMElement} from 'ink';

/** Gives its content the rows left free by what is around it. */
export default function FreeSpace({
	children,
	onRowsChange,
}: {
	readonly children: (rows: number) => ReactNode;
	readonly onRowsChange?: (rows: number) => void;
}) {
	const ref = useRef<DOMElement>(null as unknown as DOMElement);
	const {height} = useBoxMetrics(ref);
	useEffect(() => {
		onRowsChange?.(height);
	}, [height, onRowsChange]);
	return (
		<Box
			ref={ref}
			flexDirection="column"
			flexGrow={1}
			flexShrink={1}
			flexBasis={0}
			overflow="hidden"
		>
			{height > 0 && children(height)}
		</Box>
	);
}
