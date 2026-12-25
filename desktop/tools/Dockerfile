# The programs that read CDs, for the AppImage: static, so that they run on every Linux. The pacman package takes those of Arch.
# `pnpm run package` builds this into tools/bin.
FROM alpine:3.23 AS build
RUN apk add --no-cache build-base curl linux-headers pkgconf xz
WORKDIR /src
COPY sources.txt SHA256SUMS ./
RUN xargs -n 1 curl -fsSLO --retry 3 < sources.txt && sha256sum -c SHA256SUMS && for file in *.tar.*; do tar xf "$file"; done
ENV CFLAGS="-O2" PKG_CONFIG="pkg-config --static" PKG_CONFIG_PATH=/usr/local/lib/pkgconfig
RUN cd libogg-* && ./configure --quiet --disable-shared && make -s -j"$(nproc)" install
RUN cd flac-* \
    && ./configure --quiet --disable-shared --enable-static --disable-cpplibs --disable-programs-tests --disable-examples --disable-doxygen-docs LDFLAGS=-static \
    && make -s -j"$(nproc)" LDFLAGS=-all-static install
RUN cd libcdio-2* \
    && ./configure --quiet --disable-shared --disable-cxx --disable-joliet --disable-cddb --without-cd-drive --without-cd-info \
        --without-cdda-player --without-cd-read --without-iso-info --without-iso-read --disable-example-progs \
    && make -s -j"$(nproc)" install
# Its getopt is older than C23.
RUN cd libcdio-paranoia-* \
    && ./configure CFLAGS="$CFLAGS -std=gnu17" --quiet --disable-shared --disable-cxx --disable-example-progs \
    && make -s -j"$(nproc)" LDFLAGS=-all-static install
RUN mkdir -p /out/licenses \
    && strip -o /out/flac /usr/local/bin/flac \
    && strip -o /out/cd-paranoia /usr/local/bin/cd-paranoia \
    && cp sources.txt /out/licenses/SOURCES.txt \
    && for name in libogg flac libcdio libcdio-paranoia; do \
         for file in "$name"-[0-9]*/COPYING*; do cp "$file" "/out/licenses/$name-${file##*/}"; done; \
       done

FROM scratch
COPY --from=build /out/ /
