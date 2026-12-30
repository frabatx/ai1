import React from 'react';
import {Text} from 'ink';
import type {ServiceInfo} from '../../chat/connector.js';

/** `TG`, in the colour of the service */
export default function ServiceBadge({
	service: {shortName, colors},
}: {
	readonly service: ServiceInfo;
}) {
	return <Text color={colors[0]}>{shortName}</Text>;
}
