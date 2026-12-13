/* Login-style promo carousel for standalone pages (same behaviour as login.js initLoginPromoCarousel). */
(function () {
    'use strict';
    function initLoginPromoCarousel() {
        const root = document.getElementById('login-promo');
        const slides = root ? Array.from(root.querySelectorAll('.login-promo-slide')) : [];
        if (!root || slides.length < 2) return;

        const dots = Array.from(root.querySelectorAll('.login-promo-dot'));
        const prevBtn = document.getElementById('login-promo-prev');
        const nextBtn = document.getElementById('login-promo-next');
        let index = 0;
        let timer = null;
        const INTERVAL_MS = 7000;

        function goTo(next) {
            const total = slides.length;
            index = ((next % total) + total) % total;
            slides.forEach((slide, i) => {
                const active = i === index;
                slide.classList.toggle('is-active', active);
                slide.setAttribute('aria-hidden', active ? 'false' : 'true');
            });
            dots.forEach((dot, i) => {
                dot.classList.toggle('is-active', i === index);
            });
        }

        function next() { goTo(index + 1); }
        function prev() { goTo(index - 1); }

        function start() {
            stop();
            timer = window.setInterval(next, INTERVAL_MS);
        }

        function stop() {
            if (timer) {
                window.clearInterval(timer);
                timer = null;
            }
        }

        prevBtn?.addEventListener('click', () => { prev(); start(); });
        nextBtn?.addEventListener('click', () => { next(); start(); });
        dots.forEach((dot) => {
            dot.addEventListener('click', () => {
                const to = Number(dot.getAttribute('data-slide-to'));
                if (Number.isFinite(to)) {
                    goTo(to);
                    start();
                }
            });
        });

        root.addEventListener('mouseenter', stop);
        root.addEventListener('mouseleave', start);
        root.addEventListener('focusin', stop);
        root.addEventListener('focusout', (e) => {
            if (!root.contains(e.relatedTarget)) start();
        });

        start();
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initLoginPromoCarousel);
    else initLoginPromoCarousel();
}());
