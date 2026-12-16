import {
  handlePreflightRequest,
  handleYoutubeStatusRequest,
  methodNotAllowedResponse,
} from '../../../server/cfPagesYoutubeRuntime.js';

export function onRequestOptions(context) {
  return handlePreflightRequest(context.request, context.env);
}

export async function onRequestGet(context) {
  return handleYoutubeStatusRequest(context);
}

export function onRequest(context) {
  return methodNotAllowedResponse('GET', context.request, context.env);
}
