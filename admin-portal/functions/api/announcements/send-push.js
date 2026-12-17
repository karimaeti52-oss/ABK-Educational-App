import {
  handlePreflightRequest,
  methodNotAllowedResponse,
} from '../../../server/cfPagesYoutubeRuntime.js';
import { handleSendAnnouncementPushRequest } from '../../../server/fcmPushService.js';

export function onRequestOptions(context) {
  return handlePreflightRequest(context.request, context.env);
}

export async function onRequestPost(context) {
  return handleSendAnnouncementPushRequest(context);
}

export function onRequest(context) {
  return methodNotAllowedResponse('POST', context.request, context.env);
}
