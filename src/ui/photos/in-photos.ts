/** Whether a path is Photos or Albums, where uploads go to `Photos` and the search looks through photos. */
export const inPhotos = (location: string): boolean => /^\/(photos|albums)(\/|$)/.test(location)
