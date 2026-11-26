/** Whether a path is Photos or Albums, where uploads go to `Photos/<year>` and the search looks through photos. */
export const inPhotos = (location: string): boolean => /^\/(photos|albums)(\/|$)/.test(location)
