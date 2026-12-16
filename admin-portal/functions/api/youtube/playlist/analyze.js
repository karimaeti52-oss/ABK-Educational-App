import {
  handlePreflightRequest,
  handleYoutubePlaylistAnalyzeRequest,
  methodNotAllowedResponse,
} from '../../../../server/cfPagesYoutubeRuntime.js';

export function onRequestOptions(context) {
  return handlePreflightRequest(context.request, context.env);
}

export async function onRequestPost(context) {
  return handleYoutubePlaylistAnalyzeRequest(context);
}

export function onRequest(context) {
  return methodNotAllowedResponse('POST', context.request, context.env);
}
