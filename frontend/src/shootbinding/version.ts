import { demoPage } from '../shootdemo/entry.ts'

const page = typeof location === 'undefined' ? undefined : demoPage(location.pathname)
export const shotStudio = page === 'v42'
export const commandStudio = shotStudio || page === 'v41'
export const constraintStudio = commandStudio || page === 'v40'
export const unifiedStudio = constraintStudio || page === 'v39'
export const poseViewport = unifiedStudio || page === 'v38'
export const meterStudio = poseViewport || page === 'v37'
export const fixtureStudio = meterStudio || page === 'v36'
export const liveMonitor = fixtureStudio || page === 'v35'
export const sharedStudio = liveMonitor || page === 'v34'
export const photoStudio = sharedStudio || page === 'v33'
export const artStudio = photoStudio || page === 'v32'
export const intentStudio = artStudio || page === 'v31'
export const batchStudio = intentStudio || page === 'v30'
export const inspirationStudio = page === 'v29' || batchStudio
export const inspirationKey = artStudio
  ? photoStudio
    ? sharedStudio
      ? 'inspiration34'
      : 'inspiration33'
    : 'inspiration32'
  : intentStudio
    ? 'inspiration31'
    : batchStudio
      ? 'inspiration30'
      : 'inspiration29'
export const socialApi = artStudio
  ? '/' + page + '/social/'
  : intentStudio
    ? '/v31/social/'
    : batchStudio
      ? '/v30/social/'
      : '/v29/social/'
export const pickerStudio = page === 'v28' || inspirationStudio
export const socialStudio = page === 'v27' || pickerStudio
export const referenceStudio = page === 'v26' || socialStudio
export const childStudio = page === 'v25' || referenceStudio
export const reviewStudio = page === 'v24' || childStudio
export const photographer = page === 'v23' || reviewStudio
export const outfitStudio = page === 'v22' || photographer
export const researchStudio = page === 'v21' || outfitStudio
export const poseStudio = page === 'v20' || researchStudio
export const visualDemo = page === 'v19' || poseStudio
const generationPage = visualDemo || page === 'v16' || page === 'v17' || page === 'v18'
export const generationDemo = generationPage
export const studioDemo = generationDemo || page === 'v15'
export const roomDemo = studioDemo || page === 'v14'
export const productionDemo = roomDemo || page === 'v13'
export const bindingDemo = productionDemo || page === 'v12'
export const version =
  generationPage && page
    ? page
    : studioDemo
      ? 'v15'
      : roomDemo
        ? 'v14'
        : productionDemo
          ? 'v13'
          : bindingDemo
            ? 'v12'
            : 'v11'
export const badge = bindingDemo ? version.toUpperCase() : 'V11.1'
